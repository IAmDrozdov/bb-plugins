import { expect, test, vi } from "vitest";
import { describe, forecast, waitTarget, type Event, type Info, type Threads } from "./progress";
import { layout, overview } from "./tree";
import { reader } from "./server";
import { fold, requestLog, type Log, type Request } from "./requests";
import { stringsFor } from "./strings";
import { actionText, brief, reasonText, span, when } from "./view";

const en = stringsFor("en");
const ru = stringsFor("ru");

function info(status = "active", id = "root", parentThreadId: string | null = null) {
  return {
    id,
    title: id,
    parentThreadId,
    status,
    runtime: { displayStatus: status },
    statusChangedAt: 100,
    updatedAt: 100,
    archivedAt: null,
    queuedWork: "none",
    visibility: "visible",
    hasPendingInteraction: false,
    activity: { activeBackgroundCommandCount: 0, activeBackgroundAgentCount: 0, activeWorkflowCount: 0 },
  } as Info;
}
function event(seq: number, type: Event["type"], data: object = {}, turnId = "current") {
  return { seq, type, scope: { kind: "turn", turnId }, data, createdAt: seq * 60_000 } as Event;
}
const start = event(2, "turn/started");
const end = event(9, "turn/completed", { status: "completed" });
const asRow = (r: Info, events: Event[]) => describe(r, events, null, [], 300_000);
const steps = (current: number) =>
  ["Read", "Write", "Test", "Review"].map((step, i) => ({
    step,
    status: i < current ? "completed" : i === current ? "active" : "pending",
  }));
const plan = (seq: number, current: number, turn = "current") =>
  event(seq, "turn/plan/updated", { plan: steps(current) }, turn);
const plans = [start, plan(3, 0), plan(4, 1), plan(5, 2)];
const request = (seq: number, by: Request["by"], turn: string, kind = ""): Request => ({
  seq,
  at: seq * 60_000,
  id: "r" + seq,
  by,
  kind,
  turn,
  acceptedSeq: seq + 1,
  rejected: false,
});

test("only measured transitions of a stable sequential plan produce an estimate", () => {
  const row = asRow(info(), plans);
  expect(row.estimate).toEqual({ samples: 2, at: 420_000, shortest: 60_000, longest: 60_000 });
  expect(row.plan[2]).toEqual({ text: "Test", status: "active" });
  expect(asRow(info(), [start, plan(3, 0), plan(4, 2)]).estimate).toBeNull();
  expect(asRow(info(), [...plans, plan(6, 1)]).estimate).toBeNull();
  expect(
    asRow(info(), [...plans, event(6, "turn/plan/updated", { plan: steps(2).slice(1) })]).estimate,
  ).toBeNull();
  expect(describe(info(), plans, null, [], 430_000).estimate).toBeNull();
  expect(asRow({ ...info(), hasPendingInteraction: true }, plans)).toMatchObject({
    state: "waiting",
    estimate: null,
  });
  expect(asRow(info("idle"), [...plans, end])).toMatchObject({ state: "finished", estimate: null });
  expect(forecast([], 0)).toBeNull();
});

test("a window that starts mid-step does not measure that step from the cut", () => {
  // Steps of 10 minutes; the window begins 5 minutes into the first one.
  const snapshot = (at: number, current: number) => ({ at: at * 60_000, seq: at, steps: steps(current).map((s) => ({ text: s.step, status: s.status as "active" })) });
  const cut = [snapshot(5, 0), snapshot(10, 1), snapshot(20, 2), snapshot(30, 3)];
  expect(forecast(cut, 31 * 60_000, true)?.shortest).toBe(5 * 60_000);
  expect(forecast(cut, 31 * 60_000, false)).toEqual({ at: 40 * 60_000, samples: 2, shortest: 600_000, longest: 600_000 });
});

test("a new turn discards old steps and nested tool messages", () => {
  const row = asRow(info(), [
    ...plans,
    end,
    event(10, "turn/started", {}, "next"),
    event(11, "item/completed", { item: { type: "agentMessage", text: "Nested", parentToolCallId: "tool" } }, "next"),
    event(12, "turn/plan/updated", { plan: steps(2) }),
  ]);
  expect(row).toMatchObject({ state: "working", plan: [], start: 600_000, end: null, message: "" });
});

test("a turn started by a child's report keeps the task's plan and unanswered questions", () => {
  const form = event(6, "item/completed", {
    item: { type: "agentMessage", text: 'Choose\n~~~questions\n{"questions":[{"title":"Where to store"}]}\n~~~' },
  });
  const task = [start, plan(3, 0), plan(4, 1), form, event(7, "turn/completed", { status: "completed" })];
  const report = [
    event(10, "turn/started", {}, "notice"),
    event(11, "item/completed", { item: { type: "agentMessage", text: "Got the report." } }, "notice"),
    event(12, "turn/completed", { status: "completed" }, "notice"),
  ];
  const requests = [request(1, "user", "current"), request(9, "system", "notice", "child-completed")];
  const row = describe(info("idle"), [...task, ...report], null, [], 900_000, {
    requests,
    form: null,
    complete: true,
    partial: false,
  });
  expect(row).toMatchObject({
    state: "waiting",
    reason: "questions",
    turnBy: "notice",
    workStart: start.createdAt,
    planOld: true,
    questions: ["Where to store"],
    questionsSeq: 6,
    message: "Got the report.",
    messageSeq: 11,
    estimate: null,
  });
  expect(row.plan.filter((s) => s.status !== "completed")).toHaveLength(3);
  expect(brief(row, false, en)).toEqual({ source: "Questions · 1", text: "Where to store" });
  expect(brief(row, false, ru)).toEqual({ source: "Вопросы · 1", text: "Where to store" });
  // The user's answer starts a task turn: the old plan and form are gone.
  const answered = describe(
    info("idle"),
    [...task, ...report, event(14, "turn/started", {}, "answer"), event(15, "turn/completed", { status: "completed" }, "answer")],
    null,
    [],
    900_000,
    { requests: [...requests, request(13, "user", "answer")], form: null, complete: true, partial: false },
  );
  expect(answered).toMatchObject({ state: "finished", plan: [], questions: [], turnBy: "task" });
});

test("a form found in the messages counts when the task turn is beyond the event window", () => {
  const report = [event(10, "turn/started", {}, "notice"), event(12, "turn/completed", { status: "completed" }, "notice")];
  const row = describe(info("idle"), report, null, [], 900_000, {
    requests: [request(1, "user", "current"), request(9, "system", "notice")],
    form: { titles: ["Pick one"], seq: 6, at: 6 },
    complete: true,
    partial: false,
  });
  expect(row).toMatchObject({ state: "waiting", questions: ["Pick one"], questionsSeq: 6 });
});

test("an active thread without its turn start is working, not starting", () => {
  const nested = event(40, "turn/started", { parentToolCallId: "tool" }, "sub");
  const row = asRow(info(), [event(30, "turn/completed", { status: "completed" }, "old"), nested]);
  expect(row).toMatchObject({ state: "working", end: null });
});

test("reports the open tool and agent update without shell arguments or raw results", () => {
  const row = asRow(info(), [
    start,
    event(3, "item/completed", { item: { type: "agentMessage", text: "Running tests." } }),
    event(4, "item/started", {
      item: { type: "commandExecution", id: "cmd", command: "secret", description: "Test" },
    }),
    event(5, "item/completed", { item: { type: "toolCall", id: "other", tool: "read", result: "secret" } }),
    event(6, "item/completed", { item: { type: "reasoning", content: ["secret"] } }),
  ]);
  expect(row).toMatchObject({ message: "Running tests.", messageSeq: 3, action: "Test", actionAt: 240_000, estimate: null });
  expect(JSON.stringify(row)).not.toContain("secret");
});

test("keeps a completed turn distinct from unanswered questions and background work", () => {
  const form = event(3, "item/completed", {
    item: { type: "agentMessage", text: "Choose\n~~~questions\n{}\n~~~" },
  });
  expect(asRow(info("idle"), [start, form, end])).toMatchObject({ state: "waiting", message: "Choose" });
  const quoted = event(3, "item/completed", {
    item: { type: "agentMessage", text: "Example:\n````md\n```questions\n{}\n```\n````" },
  });
  expect(asRow(info("idle"), [start, quoted, end]).state).toBe("finished");
  const bg = info("idle");
  bg.activity.activeBackgroundAgentCount = 1;
  expect(asRow(bg, [start, end])).toMatchObject({ state: "working", reason: "background" });
  expect(asRow(info("idle"), [])).toMatchObject({ state: "idle" });
  expect(asRow(info("pending"), [])).toMatchObject({ state: "queued" });
});

test("distinguishes a manual stop and a disconnected host from successful completion", () => {
  const stop = event(4, "system/thread/interrupted", { reason: "manual-stop" });
  expect(asRow(info("idle"), [start, stop])).toMatchObject({ state: "stopped", reason: "manualStop" });
  const error = event(5, "system/error", { message: "Thread interrupted because the host daemon disconnected" });
  expect(asRow(info("error"), [start, error])).toMatchObject({
    state: "failed",
    reason: "hostLost",
  });
});

test("reads head-state to-dos but never imports them from an earlier turn", () => {
  const todos = {
    items: [{ id: "a", status: "in_progress" as const, text: "Check" }],
    updatedAt: 200,
    sourceSeq: 3,
  };
  expect(describe(info(), [start], todos, [], 400).plan[0].status).toBe("active");
  expect(describe(info(), [start], { ...todos, sourceSeq: 1 }, [], 400).plan).toEqual([]);
});

test("a running bb thread wait is read in linear time and only in its plain forms", () => {
  for (const command of [
    "bb thread wait thr_a1",
    "bb thread wait thr_a1 --status idle",
    "cd /Users/me/acme && bb thread wait thr_a1 --timeout=600",
    "/bin/zsh -lc 'bb thread wait thr_a1 --event turn/completed'",
    '"$BB_CLI" thread wait thr_a1',
  ])
    expect(waitTarget(command)).toBe("thr_a1");
  for (const command of ["bb thread wait thr_a1 && rm -rf x", "echo bb thread wait thr_a1", "bb thread wait thr_a thr_b"])
    expect(waitTarget(command)).toBeUndefined();
  const hostile = ["bb thread wait thr_a1 " + "--a ".repeat(200) + "!", "bb thread wait thr_a1 " + "-".repeat(400_000)];
  const begin = performance.now();
  for (const command of hostile) waitTarget(command);
  waitTarget("a".repeat(400_000));
  expect(performance.now() - begin).toBeLessThan(200);
});

test("the path to a working grandchild stays visible under a quiet parent", () => {
  const root = asRow(info("idle"), [start, end]);
  const child = asRow(info("idle", "child", "root"), [start, end]);
  const worker = asRow(info("active", "worker", "child"), plans);
  const old = asRow(info("idle", "old", "root"), [start, end]);
  const rows = [root, worker, child, old];
  const tree = layout(rows);
  expect(tree.main.map((r) => [r.row.id, r.depth])).toEqual([
    ["root", 0],
    ["child", 1],
    ["worker", 2],
  ]);
  expect(tree.history[0].row.id).toBe("old");
  expect(overview({ rows, at: 300_000, missing: 0, pending: 0 }, en).title).toContain("Working · 1");
});

test("an archived thread that still works stays visible and counted", () => {
  const root = asRow(info("idle"), [start, end]);
  const archived = { ...asRow(info("active", "bg", "root"), plans), archived: true };
  const tree = layout([root, archived]);
  expect(tree.main.map((r) => r.row.id)).toEqual(["root", "bg"]);
  expect(overview({ rows: [root, archived], at: 300_000, missing: 0, pending: 0 }, en).title).toBe("Working · 1");
  expect(layout([root, { ...archived, state: "failed" }]).history.map((r) => r.row.id)).toEqual(["bg"]);
});

test("a stop made during the parent's task stays visible after a turn spent on a report", () => {
  const root = { ...asRow(info("idle"), [start, end]), start: 900_000, workStart: 120_000 };
  const stopped = asRow(info("idle", "child", "root"), [start, event(5, "system/thread/interrupted", { reason: "manual-stop" })]);
  expect(layout([root, stopped]).main.map((r) => r.row.id)).toEqual(["root", "child"]);
  expect(layout([{ ...root, workStart: 900_000 }, stopped]).history.map((r) => r.row.id)).toEqual(["child"]);
});

test("parallel forecasts use the later plan and disappear for incomplete data", () => {
  const a = asRow(info(), plans);
  const b = { ...a, id: "b", estimate: { ...a.estimate!, at: 500_000 } };
  const full = { rows: [a, b], at: 300_000, missing: 0, pending: 0 };
  expect(overview(full, en).estimate).toBe(500_000);
  expect(overview({ ...full, missing: 1 }, en).estimate).toBeNull();
  expect(overview({ ...full, rows: [a, { ...b, estimate: null }] }, en).estimate).toBeNull();
});

test("states, tools, times and durations are named in the chosen language", () => {
  const row = asRow(info("error"), [
    start,
    event(3, "item/completed", { item: { type: "fileRead", id: "a", path: "/Users/me/acme/plan.md", status: "failed" } }),
    event(4, "system/thread/interrupted", { reason: "server-restarted" }),
  ]);
  expect([reasonText(row, en), actionText(row, en)]).toEqual(["The bb server restarted", "Reading plan.md · failed"]);
  expect([reasonText(row, ru), actionText(row, ru)]).toEqual(["Сервер bb перезапустился", "Чтение plan.md · ошибка"]);
  const workflow = info("idle");
  workflow.activity.activeWorkflowCount = 2;
  expect(brief(asRow(workflow, [start, end]), false, en)).toEqual({ source: "Background", text: "Running workflows · 2" });
  expect(brief(asRow(workflow, [start, end]), false, ru)).toEqual({ source: "В фоне", text: "Активных процессов workflow · 2" });
  expect([20_000, 300_000, 3_900_000].map((ms) => span(ms, en))).toEqual(["< 1 min", "5 min", "1 h 5 min"]);
  expect([20_000, 300_000, 3_900_000].map((ms) => span(ms, ru))).toEqual(["< 1 мин", "5 мин", "1 ч 5 мин"]);
  const day = new Date(2030, 0, 15, 14, 5).getTime();
  expect(when(day, en)).toBe("15 Jan 14:05");
  expect(when(day, ru)).toBe("15 янв. 14:05");
});

function api(
  threads: Info[],
  events: (args: { threadId: string; types: string[] }) => Event[] | Promise<Event[]>,
  gone: string[] = [],
) {
  const list = vi.fn(async (args: { threadId: string; types: string[] }) => events(args));
  return {
    list,
    threads: {
      experimental_listDescendants: async () => ({
        threads: [{ threadId: threads[0].id, descendantIds: [...threads.slice(1).map((t) => t.id), ...gone] }],
      }),
      list: async ({ archived, threadIds }: { archived: boolean; threadIds: string[] }) =>
        threads.filter((t) => threadIds.includes(t.id) && (t.archivedAt !== null) === archived),
      events: { list },
      experimental_headState: async () => {
        throw Error("unavailable");
      },
      message: async () => ({ message: null, before: [], after: [] }),
    } as unknown as Threads,
  };
}

test("batches archived and hidden descendants, shares reads and isolates a broken history", async () => {
  const root = info("idle");
  const child = { ...info("idle", "old", "root"), archivedAt: 200 };
  const { threads, list } = api(
    [root, child, info("idle", "broken", "root")],
    ({ threadId, types }) => {
      if (threadId === "broken") throw Error("unavailable");
      return types.includes("turn/started") ? [end, start] : [];
    },
    ["gone"],
  );
  const collect = reader(threads);
  const read = (history = false) => collect("root", new AbortController().signal, history);
  const [a] = await Promise.all([read(), read()]);
  expect(a.missing).toBe(1);
  expect(a.rows.find((r) => r.id === "old")).toMatchObject({ archived: true, deferred: true });
  expect(a.rows.find((r) => r.id === "broken")).toMatchObject({ stale: true, state: "unknown" });
  expect(list.mock.calls.some(([arg]) => arg.threadId === "old")).toBe(false);
  const opened = await read(true);
  expect(opened.rows.find((r) => r.id === "old")).toMatchObject({ archived: true, state: "finished", deferred: false });
  await read();
  const milestones = list.mock.calls.filter(([arg]) => arg.threadId === "root" && arg.types.includes("turn/completed"));
  expect(milestones).toHaveLength(1);
});

test("a failed secondary read leaves a note instead of discarding the row", async () => {
  const root = info("active");
  const { threads } = api([root], ({ types }) => (types.includes("turn/started") ? [start] : []));
  const report = await reader(threads)("root", new AbortController().signal);
  expect(report.rows[0]).toMatchObject({ state: "working", stale: false, partial: true });
});

test("a tree larger than any fixed cache settles and stops re-reading quiet rows", async () => {
  const many = [info("idle"), ...Array.from({ length: 520 }, (_, i) => info("idle", "t" + i, "root"))];
  const { threads, list } = api(many, ({ types }) => (types.includes("turn/started") ? [end, start] : []));
  const collect = reader(threads, requestLog(), 4000);
  let report = await collect("root", new AbortController().signal);
  for (let i = 0; i < 20 && report.pending; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    report = await collect("root", new AbortController().signal);
  }
  expect(report.pending).toBe(0);
  expect(report.rows.filter((r) => r.state === "unknown")).toHaveLength(0);
  const calls = list.mock.calls.length;
  await collect("root", new AbortController().signal);
  expect(list.mock.calls.length).toBe(calls);
});

test("the request log reads only new events after the first pass and keeps the turn of each request", async () => {
  const log: Log = { top: 0, list: [], complete: false };
  const requested = (seq: number, initiator: string, senderThreadId: string | null = null) =>
    ({ seq, type: "client/turn/requested", scope: { kind: "thread" }, createdAt: seq, data: { requestId: "q" + seq, initiator, senderThreadId } }) as unknown as Event;
  const accepted = (seq: number, id: string, turnId: string) =>
    ({ seq, type: "turn/input/accepted", scope: { kind: "turn", turnId }, createdAt: seq, data: { clientRequestId: id } }) as unknown as Event;
  fold(log, [accepted(3, "q2", "t1"), requested(2, "agent", "dad"), requested(5, "agent", "kid"), requested(7, "system")], "dad");
  expect(log.list.map((r) => [r.by, r.turn])).toEqual([
    ["parent", "t1"],
    ["thread", null],
    ["system", null],
  ]);
  const calls: unknown[] = [];
  const threads = {
    events: {
      list: async (args: { order: string; afterSeq?: number }) => {
        calls.push([args.order, args.afterSeq]);
        return args.order === "desc" ? [accepted(3, "q2", "t1"), requested(2, "user")] : [];
      },
    },
  } as unknown as Threads;
  const read = requestLog();
  await read(threads, "a", null, new AbortController().signal);
  await read(threads, "a", null, new AbortController().signal);
  expect(calls).toEqual([
    ["desc", undefined],
    ["asc", 3],
  ]);
});
