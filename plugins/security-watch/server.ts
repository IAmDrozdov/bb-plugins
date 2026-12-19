// The backend: reads the engine's records, edits its config and passes it decisions.
import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { experimental_execHostFile } from "@get-bb/plugin-sdk/process";
import { stat } from "node:fs/promises";
import { z } from "zod";
import { ConfigRefusal, createConfig, samePlace } from "./config";
import { rpcContract, type SettingsView } from "./contract";
import { createEngine, EngineError, type Exec } from "./engine";
import { createLive } from "./live";
import { inWork, isWaiting, type FixSummary } from "./model";
import { belongs, createStore, expandHome } from "./store";

/** How long a decision blocks another one while the record still waits. */
const DECISION_HOLDS_MS = 5 * 60_000;
/** A cold start of the engine, until its record changes. */
const ENGINE_STARTS_MS = 30_000;

/** How long a fix without a run in the list stays in it after its end, so the end is seen. */
const END_SHOWN_MS = 60 * 60_000;

const execute: Exec = (command, args, options) => experimental_execHostFile(command, args, { encoding: "utf8", ...options });

const isFullPath = (value: string) => /^(\/|~\/)/.test(value.trim());
/** A full path, or empty until it is filled in. */
const pathSetting = z.string().max(4096).refine((value) => value.trim() === "" || isFullPath(value), "Нужен полный путь: /… или ~/…");
/** A file inside the repository: not a full path, and no way up. */
const insideSetting = z
  .string()
  .max(400)
  .refine((value) => {
    const parts = value.trim().split("/");
    return parts.every((part) => part !== "" && part !== "." && part !== ".." && !/[\\\u0000-\u001f]/.test(part));
  }, "Нужен путь внутри репозитория, например tools/audit.py");

export function createPlugin(exec: Exec, now: () => number = Date.now) {
  return async function plugin(bb: BbPluginApi) {
    const settings = bb.settings.define({
      repoPath: {
        type: "string",
        label: "Репозиторий движка",
        description: "Полный путь к папке, где лежит движок проверок.",
        experimental_schema: pathSetting,
        default: "",
      },
      engineScript: {
        type: "string",
        label: "Скрипт движка",
        description: "Путь к скрипту внутри репозитория. Плагин запускает его через .venv/bin/python3 того же репозитория.",
        experimental_schema: insideSetting,
        default: "audit.py",
      },
      stateFolder: {
        type: "string",
        label: "Папка записей",
        description: "Полный путь к папке, куда движок пишет проверки, исправления и журналы.",
        experimental_schema: pathSetting,
        default: "",
      },
    });

    const placed = (path: string) => (path.trim() === "" ? null : expandHome(path));
    const repo = async () => placed((await settings.get()).repoPath);
    const script = async () => (await settings.get()).engineScript.trim();
    // The engine's own variable works here too, until the setting names a folder.
    const folder = async () => placed((await settings.get()).stateFolder || (process.env.SECURITY_WATCH_STATE ?? ""));

    const store = createStore({ folder, now, changed: (tags) => bb.rpc.experimental_invalidate(tags) });
    const engine = createEngine({ repo, script, folder, exec, now });
    const config = createConfig({ folder, repo, serverCapable: async () => (await engine.describe()).serverCapable });
    const live = createLive(store, now, (message) => bb.log.warn(message));

    bb.background.service("records", { start: (signal) => live.run(signal) });
    settings.onChange(() => {
      bb.rpc.experimental_invalidateAll();
      live.wake();
    });

    const refusal = (code: "invalid" | "not_found" | "conflict", message: string) => new experimental_PluginRpcRefusal({ code, message });
    /** Engine and config refusals reach the screen as messages, not as plugin errors. */
    async function answered<T>(work: () => Promise<T>): Promise<T> {
      try {
        return await work();
      } catch (error) {
        if (error instanceof EngineError || error instanceof ConfigRefusal) throw refusal("invalid", error.message);
        throw error;
      }
    }

    async function settingsView(): Promise<SettingsView> {
      const empty = { ready: true, error: null, stored: true, fixMode: null, targets: [], engineError: null };
      if ((await repo()) === null || (await folder()) === null) return { ...empty, ready: false };
      let read: Awaited<ReturnType<typeof config.read>>;
      try {
        read = await config.read();
      } catch (error) {
        if (!(error instanceof ConfigRefusal)) throw error;
        return { ...empty, error: error.message };
      }
      let able = { serverCapable: [] as string[], fixable: [] as string[] };
      let engineError: string | null = null;
      try {
        able = await engine.describe();
      } catch (error) {
        engineError = error instanceof Error ? error.message : String(error);
      }
      const among = async (paths: string[], path: string) => (await Promise.all(paths.map((each) => samePlace(each, path)))).includes(true);
      const targets = await Promise.all(
        read.targets.map(async (target) => ({
          ...target,
          exists: await stat(target.path).then((info) => info.isDirectory(), () => false),
          serverCapable: await among(able.serverCapable, target.path),
          fixable: await among(able.fixable, target.path),
        })),
      );
      return { ...empty, stored: read.stored, fixMode: read.fixMode, targets, engineError };
    }

    const edited = (change: () => Promise<void>) =>
      answered(async () => {
        await change();
        bb.rpc.experimental_invalidate(["config"]);
        return settingsView();
      });

    /** Decisions sent to the engine and until when they hold: a second click must not start a second deploy. */
    const decided = new Map<string, number>();
    async function decide(id: string, act: (id: string) => Promise<void>, seen: number | null): Promise<{ ok: true }> {
      if ((decided.get(id) ?? 0) > now()) throw refusal("conflict", "Решение уже отправлено. Если через пять минут ничего не изменится, повтори.");
      decided.set(id, Infinity);
      let hold = false;
      try {
        const read = await store.fix(id);
        if (read.status === "missing") throw refusal("not_found", "Этого исправления больше нет.");
        if (read.status === "damaged") throw refusal("invalid", read.message);
        if (!isWaiting(read.value)) throw refusal("conflict", "Это исправление уже не ждёт решения.");
        if (read.value.approval.decision !== null) throw refusal("conflict", "Решение по этому исправлению уже принято.");
        if (seen !== null && read.value.updatedAt !== seen) throw refusal("conflict", "Исправление успело измениться. Посмотри ещё раз.");
        // Without a clear answer the engine may be at work already, so the decision holds too.
        await answered(() => act(id).catch((error: unknown) => {
          hold = error instanceof EngineError && error.unsure;
          throw error;
        }));
        hold = true;
        await store.refresh();
        return { ok: true };
      } finally {
        if (hold) {
          decided.set(id, now() + DECISION_HOLDS_MS);
          live.expect(ENGINE_STARTS_MS);
        } else decided.delete(id);
      }
    }

    bb.rpc.register(rpcContract, {
      async runs({ ids }) {
        const { runs, fixes } = await store.current();
        const asked = new Set(ids);
        const listed = runs.filter((run) => asked.has(run.id));
        const ofList = (fix: FixSummary) => (fix.runId !== null && asked.has(fix.runId)) || listed.some((run) => belongs(fix, run));
        const justEnded = (fix: FixSummary) => fix.finishedAt !== null && now() - Date.parse(fix.finishedAt) < END_SHOWN_MS;
        return {
          runs: listed.map((run) => ({ run, fixes: fixes.filter((fix) => belongs(fix, run)).reverse() })),
          running: runs.find((run) => run.state === "running") ?? null,
          elsewhere: fixes.filter((fix) => !ofList(fix) && (isWaiting(fix) || inWork(fix) || justEnded(fix))).reverse(),
        };
      },
      async run_get({ id }) {
        const [run, snapshot] = await Promise.all([store.run(id), store.current()]);
        const fixIds = run.status === "ok" ? run.value.fixIds : [];
        return { run, fixes: snapshot.fixes.filter((fix) => belongs(fix, { id, fixIds })).reverse() };
      },
      fix_get: ({ id }) => store.fix(id),
      fix_diff: ({ id }) => store.diff(id),
      log_get: ({ fixId, stepId }) => store.log(fixId, stepId),
      fix_approve: ({ id, updatedAt }) => decide(id, engine.approve, updatedAt),
      fix_reject: ({ id }) => decide(id, engine.reject, null),
      settings_get: settingsView,
      async suggestions() {
        const [{ primaryHostId }, projects, known] = await Promise.all([
          bb.sdk.system.config(),
          bb.sdk.projects.list(),
          config.read().then((read) => read.targets, () => []),
        ]);
        const folders: { name: string; path: string }[] = [];
        for (const project of projects)
          for (const source of project.sources) {
            if (source.hostId !== primaryHostId || folders.some((each) => each.path === source.path)) continue;
            if (!(await stat(source.path).then((info) => info.isDirectory(), () => false))) continue;
            const taken = await Promise.all(known.map((target) => samePlace(target.path, source.path)));
            if (!taken.includes(true)) folders.push({ name: project.name, path: source.path });
          }
        return { folders };
      },
      fix_mode_set: ({ mode }) => edited(() => config.setFixMode(mode)),
      target_add: ({ path }) => edited(() => config.add(path)),
      target_update: ({ id, enabled, checks }) => edited(() => config.update(id, { enabled, checks })),
      target_remove: ({ id }) => edited(() => config.remove(id)),
    });
  };
}

export default createPlugin(execute);
