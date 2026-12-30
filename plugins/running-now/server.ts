// Running Now backend: what works now, holding messages of paused threads, stopping threads and ending their processes.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { findForms } from "./forms";
import { author } from "./hold";
import { hostContract, type Game } from "./host-contract";
import { buildOverview, type ThreadNow } from "./overview";
import { createPauser } from "./pauser";
import { CHANGED, rpcContract } from "./schema";
import { automationsSchema, createSchedules, readAutomations, runSchema, runsSchema } from "./schedules";
import { createRelief } from "./relief";
import type { ThreadPlace } from "./relief-items";
import { createStore } from "./store";

export { rpcContract };

const FACTS_FRESH_MS = 30_000;
/** How often a slowed thread is looked at again, and how long a look for the game holds. */
const SWEEP_MS = 15_000;
const GAME_FRESH_MS = 8_000;
const THREADS_PAGE = 200;
const UNLOAD_WAIT_MS = 15_000;
const sleep = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms).unref());
const WAIT_REASON = "На паузе: уйдёт, когда нажмёте «Продолжить»";

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    busyCpu: {
      type: "number",
      label: "С какой нагрузки завершать процесс, % ядра",
      description: "Кнопка «Всё на паузу» завершает процессы тредов, которые занимают столько или больше. Остальные остаются. Пауза одного треда процессы не трогает.",
      experimental_schema: z.number().min(1).max(100),
      default: 10,
    },
    resumeGap: {
      type: "number",
      label: "Пауза между тредами при продолжении, секунды",
      description: "Треды продолжают работу по одному, чтобы не нагрузить компьютер разом.",
      experimental_schema: z.number().int().min(0).max(600),
      default: 20,
    },
    gameFolders: {
      type: "string",
      label: "Как узнать игру",
      description: "Части пути через запятую: программа, которая запущена из такой папки, считается игрой. По умолчанию — игры из Steam.",
      default: "/steamapps/common/",
    },
  });
  const store = createStore(bb.storage);
  const machine = bb.hosts.experimental_client({ contract: hostContract });
  // Processes are read on the machine bb runs on; threads of other machines are paused without them.
  const hostId = async () => {
    const { primaryHostId } = await bb.sdk.system.config();
    if (primaryHostId === null) throw new Error("у сервера bb нет своей машины");
    return primaryHostId;
  };

  const facts = new Map<string, { at: number; value: ThreadNow | null }>();
  async function thread(threadId: string): Promise<ThreadNow | null> {
    const cached = facts.get(threadId);
    if (cached !== undefined && Date.now() - cached.at < FACTS_FRESH_MS) return cached.value;
    let value: ThreadNow | null = null;
    try {
      const found = await bb.sdk.threads.get({ threadId });
      value = { id: threadId, title: found.title ?? found.titleFallback ?? "Без названия", parentId: found.parentThreadId, createdAt: found.createdAt, since: null, waits: false, background: false };
    } catch (error) {
      if ((error as { status?: unknown }).status !== 404) throw error;
    }
    if (facts.size > 1_000) facts.clear();
    facts.set(threadId, { at: Date.now(), value });
    return value;
  }

  /** What the threads do at this moment, in one read; archived ones may be missing. */
  async function threadsNow(ids: string[]): Promise<ThreadNow[]> {
    const pages = [];
    for (let at = 0; at < ids.length; at += THREADS_PAGE) pages.push(bb.sdk.threads.list({ threadIds: ids.slice(at, at + THREADS_PAGE), includeHidden: true, limit: THREADS_PAGE }));
    return (await Promise.all(pages)).flat().map((each) => ({
      id: each.id,
      title: each.title ?? each.titleFallback ?? "Без названия",
      parentId: each.parentThreadId,
      createdAt: each.createdAt,
      since: each.statusChangedAt,
      waits: each.hasPendingInteraction,
      background: each.archivedAt === null && each.activity.activeBackgroundAgentCount + each.activity.activeBackgroundCommandCount + each.activity.activeWorkflowCount > 0,
    }));
  }

  /** When the oldest open question of a thread was asked. */
  async function askedAt(threadId: string): Promise<number | null> {
    const open = (await bb.sdk.threads.interactions.list({ threadId }).catch(() => [])).filter((each) => each.status === "pending");
    return open.length === 0 ? null : Math.min(...open.map((each) => each.createdAt));
  }

  /** The threads among these whose last reply holds a form. */
  const asking = (threadIds: string[]) =>
    findForms(threadIds, { read: async (threadId) => (await bb.sdk.threads.output({ threadId })).output ?? "", sleep, warn: (text) => bb.log.warn(text) });

  const running = async () => (await bb.sdk.threads.listRunning()).map((each) => each.id);
  const scan = async () => machine.call("scan", {}, { hostId: await hostId() });
  const end = async (jobs: { threadId: string; pid: number; startedAt: string }[]) =>
    (await machine.call("end", { jobs: jobs.map(({ threadId, pid, startedAt }) => ({ threadId, pid, startedAt })) }, { hostId: await hostId() })).ended;

  const pauser = createPauser({
    store,
    running,
    background: async (ids) => (await threadsNow(ids)).filter((each) => each.background).map((each) => each.id),
    asking,
    thread,
    scan,
    end,
    async stop(threadId) {
      await bb.sdk.threads.stop({ threadId });
    },
    async goOn(threadId, text) {
      const found = await bb.sdk.threads.get({ threadId });
      if (found.archivedAt !== null) return;
      // The agent never got this message: send it, instead of a note about work it has not begun.
      if (found.failedTurn !== null && !found.failedTurn.inputAccepted) {
        if (!found.failedTurn.retryQueued) await bb.sdk.threads.retry({ threadId, reason: "После паузы" });
        return;
      }
      await bb.sdk.threads.send({ threadId, mode: "auto", input: [{ type: "text", text, mentions: [] }] });
    },
    recheck: () => bb.experimental_hooks.recheck("message.dispatch"),
    busyCpu: async () => (await settings.get()).busyCpu,
    resumeGapMs: async () => (await settings.get()).resumeGap * 1000,
    changed: () => bb.realtime.publish(CHANGED, null),
    warn: (text) => bb.log.warn(text),
    sleep,
    now: Date.now,
  });

  const gameFolders = async () => (await settings.get()).gameFolders.split(",").map((each) => each.trim()).filter((each) => each.length >= 3).slice(0, 20);
  let lastGame: { at: number; value: Promise<Game | null> } = { at: -Infinity, value: Promise.resolve(null) };
  const relief = createRelief({
    store,
    running,
    scan,
    async threads() {
      const all: ThreadPlace[] = [];
      for (let offset = 0; offset < 5_000; offset += THREADS_PAGE) {
        const page = await bb.sdk.threads.list({ archived: false, includeHidden: true, limit: THREADS_PAGE, offset });
        for (const each of page)
          all.push({
            id: each.id,
            title: each.title ?? each.titleFallback ?? "Без названия",
            parentId: each.parentThreadId,
            branch: each.environmentBranchName,
            worktree: each.environmentIsWorktree === true ? each.environmentPath : null,
            createdAt: each.createdAt,
            waits: each.hasPendingInteraction || each.queuedWork !== "none" || Object.values(each.activity).some((count) => typeof count === "number" && count > 0),
          });
        if (page.length < THREADS_PAGE) break;
      }
      return all;
    },
    game() {
      if (Date.now() - lastGame.at > GAME_FRESH_MS) {
        const value = (async () => (await machine.call("game", { folders: await gameFolders() }, { hostId: await hostId() })).game)();
        value.catch(() => undefined);
        lastGame = { at: Date.now(), value };
      }
      return lastGame.value;
    },
    surroundings: async () => machine.call("surroundings", { folders: await gameFolders() }, { hostId: await hostId() }),
    async slow(threadIds, on) {
      if (threadIds.length > 0) await machine.call("slow", { threadIds, on }, { hostId: await hostId(), timeoutMs: 60_000 });
    },
    containers: async (ids, action) => machine.call("containers", { ids, action }, { hostId: await hostId(), timeoutMs: 90_000 }),
    apps: async (ids, action) => machine.call("apps", { ids, action, folders: await gameFolders() }, { hostId: await hostId(), timeoutMs: 180_000 }),
    pause: (threadIds) => pauser.pause(threadIds, { everything: false, endBusy: true }),
    async unload(threadIds) {
      const left: string[] = [];
      await Promise.all(
        threadIds.map(async (threadId) => {
          const late = new Promise<"late">((resolve) => setTimeout(() => resolve("late"), UNLOAD_WAIT_MS).unref());
          const done = bb.sdk.threads.stop({ threadId }).then(() => "done" as const);
          const answer = await Promise.race([done, late]).catch((error: unknown) => {
            bb.log.warn(`could not unload ${threadId}: ${error instanceof Error ? error.message : String(error)}`);
            return "late" as const;
          });
          done.catch(() => undefined);
          if (answer === "late") left.push(threadId);
        }),
      );
      return left;
    },
    async resume(threadIds) {
      await pauser.resume(threadIds);
    },
    busyCpu: async () => (await settings.get()).busyCpu,
    changed: () => bb.realtime.publish(CHANGED, null),
    warn: (text) => bb.log.warn(text),
    now: Date.now,
  });
  const sweep = () => relief.sweep().catch((error: unknown) => bb.log.warn(`could not slow new processes: ${error instanceof Error ? error.message : String(error)}`));

  const automations = <T>(method: string, input: Record<string, string | number> | null, outputSchema: z.ZodType<T>) =>
    bb.sdk.plugins.callRpc({ pluginId: "automations", method: `automations_${method}`, input, outputSchema });
  const schedules = createSchedules({
    store,
    async list() {
      try {
        return readAutomations(await automations("overview", null, automationsSchema));
      } catch (error) {
        if ((error as { code?: unknown }).code === "plugin_not_running") return null;
        throw error;
      }
    },
    lastRun: async (target) => (await automations("runs", { ...target, limit: 1 }, runsSchema)).runs[0]?.startedAt ?? null,
    async turn(on, target) {
      await automations(on ? "resume" : "pause", target, z.unknown());
    },
    start: async (target, key) => (await automations("run", { ...target, idempotencyKey: key }, runSchema)).run.startedAt,
    changed: () => bb.realtime.publish(CHANGED, null),
    warn: (text) => bb.log.warn(text),
    now: Date.now,
  });

  bb.experimental_hooks.on("message.dispatch", (ctx) => {
    try {
      const verdict = pauser.decide({
        threadId: ctx.thread.id,
        initiator: author(ctx.initiator, ctx.originPluginId),
        senderThreadId: ctx.senderThreadId,
        queued: ctx.queuedMessages.map(({ initiator, originPluginId, createdAt }) => ({ initiator: author(initiator, originPluginId), createdAt })),
      });
      return verdict === "wait" ? { action: "wait", reason: WAIT_REASON } : { action: "proceed" };
    } catch (error) {
      // bb refuses the message when a hook throws: a broken pause must not cut the user off from the threads.
      bb.log.error(`could not decide about a message: ${error instanceof Error ? error.message : String(error)}`);
      return { action: "proceed" };
    }
  });
  bb.events.on("thread.active", ({ thread: { id, parentThreadId } }) => {
    // Its turn may start a new agent, which begins at full speed.
    if (relief.concerns(id, parentThreadId)) void sweep();
    return pauser.onActive(id);
  });
  bb.events.on("message.dispatched", ({ entry }) => pauser.onDispatched(entry.threadId));
  bb.events.on("thread.archived", ({ thread: { id } }) => pauser.forget(id));
  bb.events.on("thread.deleted", ({ thread: { id } }) => pauser.forget(id));

  bb.background.service("resume", {
    async start(signal) {
      void pauser.startDrain();
      await new Promise<void>((resolve) => (signal.aborted ? resolve() : signal.addEventListener("abort", () => resolve(), { once: true })));
      pauser.dispose();
    },
  });

  bb.background.service("game-mode", {
    async start(signal) {
      while (!signal.aborted) {
        await sweep();
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, SWEEP_MS);
          signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
        });
      }
    },
  });

  bb.rpc.register(rpcContract, {
    async overview({ working, waiting }) {
      let problem: string | null = null;
      const [ids, found, { busyCpu }, timed] = await Promise.all([
        running(),
        scan().catch((error: unknown) => {
          problem = error instanceof Error ? error.message : String(error);
          return null;
        }),
        settings.get(),
        schedules.read(),
      ]);
      const paused = store.rows();
      const wanted = [...new Set([...ids, ...working, ...waiting, ...(found?.jobs ?? []).map((job) => job.threadId), ...paused.map((row) => row.threadId)])];
      const known = new Map((await threadsNow(wanted)).map((each) => [each.id, each]));
      await Promise.all([...known.values()].filter((each) => each.waits).map(async (each) => known.set(each.id, { ...each, since: await askedAt(each.id) })));
      let missing = [...new Set([...wanted, ...[...known.values()].map((each) => each.parentId).filter((id) => id !== null)])].filter((id) => !known.has(id));
      // Parents too: a child is listed under the nearest one that is listed.
      for (let level = 0; missing.length > 0 && level < 20; level++) {
        const read = (await Promise.all(missing.map(thread))).filter((each) => each !== null);
        for (const each of read) known.set(each.id, each);
        missing = [...new Set(read.map((each) => each.parentId).filter((id) => id !== null))].filter((id) => !known.has(id));
      }
      return buildOverview({ running: ids, waiting, scan: found, facts: known, paused, schedules: timed.on, pausedSchedules: timed.paused, schedulesProblem: timed.problem, quietSince: store.hold().quiet?.since ?? null, busyCpu, problem, now: Date.now() });
    },
    asking: ({ threadIds }) => asking(threadIds),
    state: () => ({ on: store.hold().quiet !== null || store.rows().length > 0 || store.schedules().length > 0 || store.reliefState() !== null, still: relief.isStill() }),
    async pause({ threadIds, scheduleIds, everything }) {
      const [threads, timed] = await Promise.all([pauser.pause(threadIds, { everything, endBusy: everything }), schedules.pause(scheduleIds)]);
      return { paused: threads.paused + timed.paused, failed: [...threads.failed, ...timed.failed] };
    },
    async resume({ threadIds }) {
      const [resumed] = await Promise.all([pauser.resume(threadIds), threadIds === null ? schedules.resume(null) : null]);
      return resumed;
    },
    async schedule({ id, action }) {
      await (action === "resume" ? schedules.resume([id]) : schedules[action](id));
      return null;
    },
    async endProcess(job) {
      return { ended: (await end([job])).length > 0 };
    },
    relief: () => relief.read(),
    relief_state: () => relief.state(),
    async relief_apply({ choices, before }) {
      void relief.apply(choices, before);
      return { started: true };
    },
    async relief_undo({ ids }) {
      void relief.undo(ids);
      return { started: true };
    },
  });
}
