import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Entry, Reason, Step, Tool } from "./schema";
import { formTitles } from "./questions";
import { isBb, single } from "./shell";
import { turnSender, workTurn, type Request } from "./requests";

export type Threads = BbPluginApi["sdk"]["threads"];
export type Info = Awaited<ReturnType<Threads["list"]>>[number];
export type Event = Awaited<ReturnType<Threads["events"]["list"]>>[number];
type Item = Extract<Event, { type: "item/completed" }>["data"]["item"];
type Todos = Awaited<ReturnType<Threads["experimental_headState"]>>["pendingTodos"];
type Plan = { at: number; seq: number; steps: Step[] };
export type Form = { titles: string[]; seq: number; at: number };

export function excerpt(value: string, size = 300) {
  const clean = value.slice(0, 2000).replace(/\s+/g, " ").trim();
  return clean.length <= size ? clean : clean.slice(0, size).trimEnd() + "…";
}

export function backgroundCount(info: Info) {
  const a = info.activity;
  return a.activeBackgroundAgentCount + a.activeBackgroundCommandCount + a.activeWorkflowCount;
}

/** The thread a running `bb thread wait` names, read without a regular expression over the whole line. */
export function waitTarget(command: string) {
  const words = single(command);
  if (!words || !isBb(words[0]) || words[1] !== "thread" || words[2] !== "wait") return undefined;
  const ids = words.slice(3).filter((w) => /^thr_[\w-]{1,80}$/.test(w));
  return ids.length === 1 ? ids[0] : undefined;
}

// Only compare snapshots of the same plan. A batch tick, imported checklist,
// paused step or changed scope gives no per-step duration. Without the
// snapshot that opened a step (`complete` false) its start stays unknown.
export function forecast(plans: Plan[], now: number, complete = true): Entry["estimate"] {
  const last = plans.at(-1);
  if (!last || !last.steps.some((s) => s.status === "active")) return null;
  const left = last.steps.filter((s) => s.status !== "completed").length;
  const times: number[] = [];
  let started = NaN;
  let previous: Step[] = [];
  let first = true;
  for (const { steps, at } of plans) {
    const current = steps.findIndex((s) => s.status === "active");
    if (
      steps.length !== last.steps.length ||
      steps.some((s, i) => s.text !== last.steps[i].text) ||
      current < 0 ||
      !steps.every((s, i) => s.status === (i < current ? "completed" : i === current ? "active" : "pending"))
    ) {
      previous = [];
      times.length = 0;
      started = NaN;
      first = false;
      continue;
    }
    const before = previous.findIndex((s) => s.status === "active");
    if (current !== before) {
      if (before >= 0 && current === before + 1 && at > started) times.push(at - started);
      else if (before >= 0) times.length = 0;
      started = before < 0 && !(first && complete) ? NaN : at;
    }
    first = false;
    previous = steps;
  }
  if (times.length < 2 || Number.isNaN(started)) return null;
  times.sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  const pace = (times[mid] + times[Math.floor((times.length - 1) / 2)]) / 2;
  const at = started + pace * left;
  return at > now && now - started < 2 * pace
    ? { at, samples: times.length, shortest: times[0], longest: times[times.length - 1] }
    : null;
}

/** What kind of tool ran and what it said about itself. */
function toolOf(item: Item): { tool: Tool; action: string } {
  switch (item.type) {
    case "commandExecution":
      return { tool: "command", action: item.description || "" };
    case "fileChange":
      return { tool: "edit", action: "" };
    case "fileRead":
      return { tool: "read", action: item.path.split(/[\\/]/).pop() ?? "" };
    case "search":
      return { tool: "search", action: "" };
    case "webSearch":
      return { tool: "web", action: "" };
    case "webFetch":
      return { tool: "page", action: "" };
    case "contextCompaction":
      return { tool: "compaction", action: "" };
    case "imageView":
      return { tool: "view", action: "" };
    case "imageGeneration":
      return { tool: "image", action: "" };
    case "toolCall":
      return { tool: "", action: item.tool };
    case "delegation":
      return { tool: "agent", action: item.label || "" };
    case "backgroundTask":
      return { tool: "background", action: item.workflowName || item.description || "" };
    default:
      return { tool: "", action: "" };
  }
}

const stops: Record<string, Reason> = {
  "manual-stop": "manualStop",
  "host-daemon-restarted": "daemonRestarted",
  "host-removed": "hostRemoved",
  "provider-turn-idle": "providerIdle",
  "server-restarted": "serverRestarted",
};

// Never send command lines, tool results, prompts or raw errors through the RPC.
function errorReason(text: string): Reason {
  if (/host daemon disconnected|host connection lost/i.test(text)) return "hostLost";
  if (/rate.limit|quota exceeded/i.test(text)) return "limit";
  return "failed";
}

export function base(info: Info): Entry {
  return {
    id: info.id,
    parent: info.parentThreadId,
    title: excerpt(info.title || info.titleFallback || info.id, 180),
    archived: info.archivedAt !== null,
    hidden: info.visibility === "hidden",
    state: "unknown",
    reason: "",
    last: info.statusChangedAt,
    start: null,
    end: null,
    turnBy: null,
    workStart: null,
    message: "",
    messageAt: null,
    messageSeq: null,
    tool: "",
    action: "",
    actionFailed: false,
    actionAt: null,
    plan: [],
    planAt: null,
    planOld: false,
    questions: [],
    questionsSeq: null,
    estimate: null,
    background: [],
    workflows: 0,
    waitingFor: [],
    stale: false,
    partial: false,
    deferred: false,
  };
}

/** What the server read besides the events. */
export type Context = {
  requests: Request[];
  /** A questions form found by reading the messages after the latest task. */
  form: Form | null;
  /** The events hold every plan snapshot since the latest turn started. */
  complete: boolean;
  partial: boolean;
};
const none: Context = { requests: [], form: null, complete: true, partial: false };

/** Where the latest task from the user or the parent began, as a seq, and the turns since then. */
export function workSpan(events: Event[], requests: Request[]) {
  const top = events.filter((e) => e.type === "turn/started" && !e.data.parentToolCallId);
  const start = top.at(-1);
  const work = workTurn(requests);
  const opened = work && top.find((e) => e.scope.kind === "turn" && e.scope.turnId === work.turn);
  const seq = work ? (opened?.seq ?? work.acceptedSeq ?? work.seq) : (start?.seq ?? 0);
  const turns = new Set(top.filter((e) => e.seq >= seq).map((e) => (e.scope.kind === "turn" ? e.scope.turnId : "")));
  if (work?.turn) turns.add(work.turn);
  return { start, work, seq, at: work ? (opened?.createdAt ?? work.at) : (start?.createdAt ?? null), turns };
}

// Events are ascending. The latest turn owns the status, messages and tools. The plan and an
// unanswered form belong to the latest turn the user or the parent asked for: a turn started by a
// child's report or another notice keeps them. A completed turn is not proof the task is done.
export function describe(
  info: Info,
  events: Event[],
  todos: Todos,
  tasks: string[],
  now: number,
  context: Context = none,
): Entry {
  const row = base(info);
  row.partial = context.partial;
  const span = workSpan(events, context.requests);
  const { start } = span;
  const id = start?.scope.kind === "turn" ? start.scope.turnId : null;
  const workSeq = span.work ? span.seq : (start?.seq ?? 0);
  const turns = span.work ? span.turns : new Set(id ? [id] : []);
  row.turnBy = turnSender(context.requests, id);
  row.workStart = span.at;
  const sender = (turn: string | null) => turnSender(context.requests, turn);
  const plans: Plan[] = [];
  const running = new Map<string, { tool: Tool; action: string; at: number; wait?: string }>();
  let error: Reason = "",
    stop: Reason = "";
  let result = "",
    writing = "",
    fragment = "";
  let form: Form | null | undefined;
  row.start = start?.createdAt ?? null;
  row.background = tasks;
  row.workflows = info.activity.activeWorkflowCount;
  const moving = info.status === "active" || info.status === "starting" || info.status === "pending";
  for (const e of events) {
    const turn = e.scope.kind === "turn" ? e.scope.turnId : null;
    const latest = start ? (turn ? turn === id : e.seq >= start.seq) : true;
    const work = !start && !span.work ? true : turn ? turns.has(turn) : e.seq >= workSeq;
    if (!latest && !work) continue;
    const at = e.createdAt;
    row.last = Math.max(row.last, at);
    if (work && e.type === "turn/plan/updated") plans.push({ at, seq: e.seq, steps: steps(e.data.plan) });
    if (!latest) {
      if (e.type !== "item/completed" || e.data.item.parentToolCallId) continue;
      const item = e.data.item;
      if (item.type === "planSteps") plans.push({ at, seq: e.seq, steps: steps(item.steps) });
      else if (item.type === "agentMessage" && item.text.trim()) {
        const titles = formTitles(item.text);
        if (titles) form = { titles, seq: e.seq, at };
        else if (sender(turn) !== "notice") form = null;
      }
      continue;
    }
    // Without the turn's start, an active thread's last completion belongs to an earlier turn.
    if (e.type === "turn/completed" && (start || !moving)) {
      result = e.data.status;
      row.end = at;
      if (e.data.error) error = errorReason(e.data.error.message);
    }
    if (e.type === "system/thread/interrupted") {
      stop = e.data.cause === "host-connection-lost" ? "hostLost" : (stops[e.data.reason] ?? "");
      row.end ??= at;
    }
    if (e.type === "system/error" || e.type === "provider/error") error = errorReason(e.data.message);
    if (e.type === "item/agentMessage/delta" && writing && e.data.itemId === writing && !e.data.parentToolCallId) {
      if (fragment.length < 400) fragment += e.data.delta.slice(0, 400);
      row.message = excerpt(fragment.split(/(?:```|~~~)/, 1)[0]);
      row.messageAt = at;
      row.messageSeq = null;
    }
    if (e.type !== "item/started" && e.type !== "item/completed") continue;
    const item = e.data.item;
    if (item.parentToolCallId) continue;
    const done = e.type === "item/completed";
    if (item.type === "planSteps") {
      if (work) plans.push({ at, seq: e.seq, steps: steps(item.steps) });
    } else if (item.type === "agentMessage") {
      writing = done ? "" : item.id;
      fragment = "";
      if (item.text.trim()) {
        const titles = formTitles(item.text);
        // The last message of a task turn settles its form; a notice turn can only ask a new one.
        if (titles) form = { titles, seq: e.seq, at };
        else if (done && sender(turn) !== "notice") form = null;
        row.message = excerpt(item.text.split(/\n(?:```|~~~)/, 1)[0].replace(/^(```|~~~)[\s\S]*/, ""));
        row.messageAt = at;
        row.messageSeq = done ? e.seq : null;
      }
    } else {
      const { tool, action: said } = toolOf(item);
      const action = excerpt(said, 110);
      if (!tool && !action) continue;
      if (done) {
        running.delete(item.id);
        Object.assign(row, { tool, action, actionFailed: "status" in item && item.status === "failed", actionAt: at });
      } else {
        const wait = item.type === "commandExecution" ? waitTarget(item.command) : undefined;
        running.set(item.id, { tool, action, at, wait });
      }
    }
  }
  if (form === undefined) form = context.form;
  if (todos && todos.sourceSeq >= workSeq && todos.sourceSeq > (plans.at(-1)?.seq ?? 0)) {
    plans.push({
      at: todos.updatedAt,
      seq: todos.sourceSeq,
      steps: todos.items.map((s) => ({
        text: excerpt(s.text, 200),
        status: s.status === "in_progress" ? "active" : s.status,
      })),
    });
  }
  const plan = plans.at(-1);
  row.plan = plan?.steps ?? [];
  row.planAt = plan?.at ?? null;
  row.planOld = !!plan && !!start && plan.seq < start.seq;
  if (form) {
    row.questions = form.titles;
    row.questionsSeq = form.seq;
  }
  const bg = backgroundCount(info);
  const runtime = info.runtime.displayStatus;
  const state = (value: Entry["state"], reason: Reason = "") => {
    row.state = value;
    row.reason = reason;
    return row;
  };
  if (info.hasPendingInteraction) return state("waiting", "needsAnswer");
  if (info.status === "error" || runtime === "error")
    return state("failed", error && error !== "failed" ? error : stop || "failed");
  if (info.queuedWork === "failed") return state("failed", "notSent");
  if (runtime === "waiting-for-host") return state("queued", "waitsForHost");
  if (runtime === "provisioning") return state("queued", "provisioning");
  if (info.status === "pending" || info.status === "starting" || (row.end && info.status === "active" && !bg)) {
    if (row.end) Object.assign(row, base(info), { background: tasks, workflows: row.workflows, partial: row.partial });
    return state("queued", info.status === "pending" ? "pending" : "starting");
  }
  if (info.status === "active" && bg && row.end) return state("working", "background");
  if (info.status === "stopping") return state("working", "stopping");
  if (info.status === "active") {
    const latest = [...running.values()].at(-1);
    if (latest) {
      Object.assign(row, { tool: latest.tool, action: latest.action, actionFailed: false, actionAt: latest.at });
    }
    row.waitingFor = [...new Set([...running.values()].flatMap((r) => (r.wait ? [r.wait] : [])))];
    if (!bg && !row.waitingFor.length && !row.planOld && !row.questions.length) {
      const own = plans.filter((p) => !start || p.seq >= start.seq);
      row.estimate = forecast(own, now, context.complete);
    }
    return state("working", latest ? "running" : writing && !row.message ? "writing" : "");
  }
  if (info.queuedWork === "waiting") return state("queued", "messageQueued");
  if (form && result === "completed") return state("waiting", "questions");
  if (bg) return state("working", "background");
  if (stop || result === "interrupted") return state("stopped", stop || "interrupted");
  if (result === "failed") return state("failed", error || "failed");
  return state(result === "completed" ? "finished" : "idle");
}

function steps(items: { step: string; status?: Step["status"] }[]): Step[] {
  return items.map((s) => ({ text: excerpt(s.step, 200), status: s.status ?? "pending" }));
}
