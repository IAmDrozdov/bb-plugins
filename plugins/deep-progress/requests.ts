import type { BbPluginApi } from "@get-bb/plugin-sdk";

type Threads = BbPluginApi["sdk"]["threads"];
type Event = Awaited<ReturnType<Threads["events"]["list"]>>[number];

/** Who asked for a turn: the user, the parent thread, another thread (a child's report) or bb itself. */
export type Sender = "user" | "parent" | "thread" | "system";

export type Request = {
  seq: number;
  at: number;
  id: string;
  by: Sender;
  /** bb's label for a system message, such as `child-completed`. */
  kind: string;
  /** The turn that accepted it; missing while queued or once rejected. */
  turn: string | null;
  acceptedSeq: number | null;
  rejected: boolean;
};

export const isTask = (r: Request) => r.by === "user" || r.by === "parent";

const TYPES = ["client/turn/requested", "client/turn/rejected", "turn/input/accepted"] as const;
const PAGE = 100;
const KEEP = 300;

export type Log = { top: number; list: Request[]; complete: boolean };

export function fold(log: Log, events: Event[], parent: string | null) {
  const byId = new Map(log.list.map((r) => [r.id, r]));
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    log.top = Math.max(log.top, e.seq);
    if (e.type === "client/turn/requested") {
      if (byId.has(e.data.requestId)) continue;
      const d = e.data;
      const by: Sender =
        d.initiator === "user"
          ? "user"
          : d.initiator === "agent"
            ? d.senderThreadId && d.senderThreadId === parent
              ? "parent"
              : "thread"
            : "system";
      const request: Request = {
        seq: e.seq,
        at: e.createdAt,
        id: d.requestId,
        by,
        kind: d.systemMessageKind ?? "",
        turn: null,
        acceptedSeq: null,
        rejected: false,
      };
      byId.set(request.id, request);
      log.list.push(request);
    } else if (e.type === "turn/input/accepted") {
      const request = byId.get(e.data.clientRequestId);
      if (request && e.scope.kind === "turn") {
        request.turn = e.scope.turnId;
        request.acceptedSeq = e.seq;
      }
    } else if (e.type === "client/turn/rejected") {
      const request = byId.get(e.data.requestId);
      if (request) request.rejected = true;
    }
  }
  log.list.sort((a, b) => a.seq - b.seq);
  if (log.list.length > KEEP) {
    log.list.splice(0, log.list.length - KEEP);
    log.complete = false;
  }
}

/**
 * Requests to each thread, read once and then only after the last seen seq. Shared by both tabs.
 * The first read goes back until it meets a request from the user or the parent, at most 300 events.
 */
export function requestLog(limit = 4000) {
  const logs = new Map<string, Log>();
  const inflight = new Map<string, Promise<{ list: Request[]; complete: boolean }>>();

  async function load(threads: Threads, threadId: string, parent: string | null, signal: AbortSignal) {
    const known = logs.get(threadId);
    const log: Log = known ? { ...known, list: known.list.map((r) => ({ ...r })) } : { top: 0, list: [], complete: false };
    if (known) {
      for (let page = 0; page < 3; page++) {
        const events = await threads.events.list({ threadId, signal, types: TYPES, order: "asc", afterSeq: log.top, limit: PAGE });
        fold(log, events, parent);
        if (events.length < PAGE) break;
      }
    } else {
      // A request is older than its acceptance, so fold the pages together.
      const all: Event[] = [];
      let before: number | undefined;
      for (let page = 0; page < 3; page++) {
        const events = await threads.events.list({ threadId, signal, types: TYPES, order: "desc", beforeSeq: before, limit: PAGE });
        all.push(...events);
        if (events.length < PAGE) {
          log.complete = true;
          break;
        }
        before = events[events.length - 1].seq;
        const task = events.some(
          (e) =>
            e.type === "client/turn/requested" &&
            (e.data.initiator === "user" || (e.data.initiator === "agent" && e.data.senderThreadId === parent)),
        );
        if (task) break;
      }
      fold(log, all, parent);
    }
    logs.delete(threadId);
    if (logs.size >= limit) logs.delete(logs.keys().next().value!);
    logs.set(threadId, log);
    return { list: log.list, complete: log.complete };
  }

  return function read(threads: Threads, threadId: string, parent: string | null, signal: AbortSignal) {
    const underway = inflight.get(threadId);
    if (underway) return underway;
    const job = load(threads, threadId, parent, signal).finally(() => inflight.delete(threadId));
    inflight.set(threadId, job);
    return job;
  };
}

export type RequestReader = ReturnType<typeof requestLog>;

/** The latest turn a request from the user or the parent started or joined. */
export function workTurn(list: Request[]) {
  for (let i = list.length - 1; i >= 0; i--) {
    const r = list[i];
    if (isTask(r) && r.turn && !r.rejected) return r;
  }
  return null;
}

/** Who started a turn: a task, a notice, or unknown when its request is outside the log. */
export function turnSender(list: Request[], turn: string | null) {
  if (!turn) return null;
  const mine = list.filter((r) => r.turn === turn);
  if (!mine.length) return null;
  return mine.some(isTask) ? "task" : "notice";
}
