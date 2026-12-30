import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { advisorMethod, createAdvisor } from "./advisor";
import { evidence, report, type Entry, type Report } from "./schema";
import { evidenceReader, findForm } from "./evidence";
import { requestLog, type RequestReader } from "./requests";
import { LANGUAGES } from "./strings";
import {
  base,
  backgroundCount,
  describe,
  excerpt,
  workSpan,
  type Event,
  type Form,
  type Info,
  type Threads,
} from "./progress";

const id = z.string().trim().min(1).max(160);
export const rpcContract = defineRpcContract({
  advise: advisorMethod,
  evidence: {
    input: z.object({ threadId: id, force: z.boolean().optional() }).strict(),
    output: evidence,
  },
  progress: {
    input: z.object({ threadId: id, history: z.boolean().optional() }).strict(),
    output: report,
  },
});

const milestones = [
  "turn/started",
  "turn/completed",
  "turn/plan/updated",
  "system/thread/interrupted",
  "system/error",
  "provider/error",
] as const;
const top = (e: Event) => e.type === "turn/started" && !e.data.parentToolCallId;

async function read(threads: Threads, info: Info, signal: AbortSignal, log: RequestReader) {
  const request = { threadId: info.id, signal };
  const page = { ...request, order: "desc" as const };
  const active = info.status === "active";
  let partial = false;
  // A secondary read that fails leaves a note on the row instead of discarding it.
  async function optional<T>(job: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await job();
    } catch {
      signal.throwIfAborted();
      partial = true;
      return fallback;
    }
  }
  const history: Event[] = await threads.events.list({ ...page, types: milestones, limit: 50 });
  const complete = history.length < 50 || history.some(top);
  if (!history.some(top) && history.length === 50) {
    history.push(...(await threads.events.list({ ...page, types: ["turn/started"], limit: 100 })));
  }
  history.sort((a, b) => a.seq - b.seq);
  // Fifty milestones and a hundred starts without the latest turn's own start: the row may be wrong.
  if (!history.some(top) && history.length >= 50) partial = true;
  const { list: requests } = await optional(() => log(threads, info.id, info.parentThreadId, signal), {
    list: [],
    complete: false,
  });
  const span = workSpan(history, requests);
  const start = span.start;
  const latestTurn = start?.scope.kind === "turn" ? start.scope.turnId : null;
  // The latest turn answered a notice; the plan and form of the task before it still count.
  const notice = !!span.work && !!start && span.work.turn !== latestTurn && span.seq < start.seq;
  const recent = await threads.events.list({
    ...page,
    afterSeq: start?.seq,
    types: ["item/started", "item/completed"],
    limit: active || info.status === "error" ? 32 : 6,
  });
  const message = recent.find(
    (e) =>
      (e.type === "item/started" || e.type === "item/completed") &&
      e.data.item.type === "agentMessage" &&
      !e.data.item.parentToolCallId,
  );
  if (message?.type === "item/started") {
    recent.push(
      ...(await threads.events.list({
        ...request,
        types: ["item/agentMessage/delta"],
        order: "asc",
        afterSeq: message.seq,
        limit: 32,
      })),
    );
  }
  const extra: Event[] = [];
  let form: Form | null = null;
  if (notice && span.work) {
    const oldest = history[0]?.seq ?? 0;
    const planned = history.some((e) => e.type === "turn/plan/updated" && e.seq >= span.seq);
    if (!planned && history.length >= 50 && oldest > span.seq) {
      extra.push(
        ...(await optional(
          () => threads.events.list({ ...page, types: ["turn/plan/updated"], afterSeq: span.seq - 1, limit: 1 }),
          [],
        )),
      );
    }
    if (!active) form = await optional(() => findForm(threads, info.id, span.work!.seq, requests, signal), null);
  }
  const todos =
    active || notice ? ((await optional(() => threads.experimental_headState(request), null))?.pendingTodos ?? null) : null;
  const tasks: string[] = [];
  if (backgroundCount(info)) {
    const { backgroundTasks } = await optional(() => threads.experimental_backgroundTasks.list(request), {
      backgroundTasks: [],
    });
    for (const t of backgroundTasks.slice(0, 10)) tasks.push(excerpt(t.description || t.taskType, 100));
  }
  const row = describe(
    info,
    [...history, ...extra, ...recent].sort((a, b) => a.seq - b.seq),
    todos,
    tasks,
    Date.now(),
    { requests, form, complete, partial },
  );
  if (active) {
    // A long running command or streaming response can be making progress
    // without having completed a timeline item yet.
    const [last] = await optional(
      () =>
        threads.events.list({
          ...page,
          afterSeq: start?.seq,
          limit: 1,
          types: [
            "item/agentMessage/delta",
            "item/commandExecution/outputDelta",
            "item/toolCall/progress",
            "item/backgroundTask/progress",
            "item/delegation/progress",
            "thread/tokenUsage/updated",
          ],
        }),
      [],
    );
    if (last) row.last = Math.max(row.last, last.createdAt);
  }
  row.partial ||= partial;
  return row;
}

function busy(info: Info) {
  return (
    info.hasPendingInteraction ||
    info.status !== "idle" ||
    backgroundCount(info) > 0 ||
    info.queuedWork !== "none"
  );
}

// A read belongs to the window that asked for it. No daemon or persistent store.
// Reuse settled rows until a status stamp changes, share concurrent reads, and
// let the first paint show a partial tree while slower histories arrive.
export function reader(threads: Threads, log: RequestReader = requestLog(), limit = 4000) {
  type Snapshot = { stamp: string; at: number; row: Entry };
  const cache = new Map<string, Snapshot>();
  const inflight = new Map<string, Promise<Entry>>();

  function stampOf(info: Info) {
    return JSON.stringify([
      info.updatedAt,
      info.statusChangedAt,
      info.status,
      info.runtime.displayStatus,
      info.hasPendingInteraction,
      info.queuedWork,
      info.activity,
      info.parentThreadId,
      info.archivedAt,
      info.title,
      info.visibility,
    ]);
  }

  function inspect(info: Info): Promise<Entry> {
    const stamp = stampOf(info);
    const old = cache.get(info.id);
    const active = info.status === "active" || backgroundCount(info) > 0;
    if (old?.stamp === stamp && (!active || Date.now() - old.at < 3000)) return Promise.resolve(old.row);
    const underway = inflight.get(info.id);
    if (underway) return underway;
    const job = read(threads, info, AbortSignal.timeout(6000), log)
      .then((row) => {
        cache.delete(info.id);
        if (cache.size >= limit) cache.delete(cache.keys().next().value!);
        cache.set(info.id, { stamp, at: Date.now(), row });
        return row;
      })
      .catch(() => ({ ...(old?.row ?? base(info)), stale: true, estimate: null }))
      .finally(() => inflight.delete(info.id));
    inflight.set(info.id, job);
    return job;
  }

  return async function progress(root: string, signal: AbortSignal, history = false): Promise<Report> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    const tree = await threads.experimental_listDescendants({
      threadIds: [root],
      includeHidden: true,
      includeArchived: true,
      signal: deadline,
    });
    const ids = [...new Set([root, ...(tree.threads[0]?.descendantIds ?? [])])];
    const found = new Map<string, Info>();
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      for (const archived of [false, true]) {
        const missing = chunk.filter((id) => !found.has(id));
        if (!missing.length) break;
        const rows = await threads.list({
          threadIds: missing,
          archived,
          includeHidden: true,
          limit: 100,
          signal: deadline,
        });
        for (const row of rows) found.set(row.id, row);
      }
    }
    const selected = found.get(root);
    if (!selected) throw new Error("Thread unavailable");
    const rows = new Map<string, Entry>();
    // An archived thread that does nothing belongs to the history: read it once the history opens.
    const later = (info: Info) => !history && info.id !== root && info.archivedAt !== null && !busy(info);
    for (const info of found.values()) {
      if (!later(info)) continue;
      const known = cache.get(info.id);
      rows.set(info.id, known?.stamp === stampOf(info) ? known.row : { ...base(info), deferred: true });
    }
    const order = [
      selected,
      ...[...found.values()]
        .filter((r) => r.id !== root)
        .sort((a, b) => Number(busy(b)) - Number(busy(a)) || b.statusChangedAt - a.statusChangedAt),
    ];
    const queue = order.filter((info) => !rows.has(info.id));
    let index = 0;
    const worker = async () => {
      while (index < queue.length && !deadline.aborted) {
        const info = queue[index++];
        rows.set(info.id, await inspect(info));
      }
    };
    const work = Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
    let timer: ReturnType<typeof setTimeout>;
    await Promise.race([
      work,
      new Promise((resolve) => {
        timer = setTimeout(resolve, 180);
      }),
    ]);
    clearTimeout(timer!);
    deadline.throwIfAborted();
    return {
      rows: order.map((info) => {
        const row = rows.get(info.id);
        if (row) return row;
        const previous = cache.get(info.id)?.row;
        return previous ? { ...previous, stale: true, estimate: null } : base(info);
      }),
      missing: ids.length - found.size,
      pending: order.filter((info) => !rows.has(info.id)).length,
      at: Date.now(),
    };
  };
}

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    language: { type: "select", label: "Language", options: [...LANGUAGES], experimental_optionLabels: { en: "English", ru: "Русский" }, default: "en" },
  });
  const log = requestLog();
  const progress = reader(bb.sdk.threads, log);
  const evidenceOf = evidenceReader(log);
  const advise = createAdvisor(
    progress,
    (id, signal) => evidenceOf(bb.sdk.threads, id, true, signal),
    async () => (await settings.get()).language,
  );
  bb.rpc.register(rpcContract, {
    advise: (input, { experimental_signal }) => advise(input, experimental_signal),
    evidence: ({ threadId, force }, { experimental_signal }) =>
      evidenceOf(bb.sdk.threads, threadId, !!force, experimental_signal),
    progress: ({ threadId, history }, { experimental_signal }) =>
      progress(threadId, experimental_signal, !!history),
  });
}
