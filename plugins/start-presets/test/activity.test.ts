import assert from "node:assert/strict";
import { test } from "node:test";
import { countActivity, countThreads, markAsking, markReady, rowActivity, stateOf, sumActivity, type ActivityThread } from "../activity.ts";

let nextId = 0;
const thread = (over: Partial<ActivityThread>): ActivityThread => ({
  id: `t${nextId++}`,
  parentThreadId: null,
  projectId: "a",
  status: "idle",
  runtimeStatus: "idle",
  indicator: "none",
  activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
  hasPendingInteraction: false,
  isUnread: false,
  isPinned: false,
  isHidden: false,
  isArchived: false,
  ...over,
});

test("counts working, waiting, done and failed threads per project", () => {
  const counts = countActivity(
    [
      thread({ status: "active", runtimeStatus: "active", indicator: "runtime" }),
      thread({ status: "active", hasPendingInteraction: true, indicator: "waiting-for-input" }),
      thread({ isUnread: true, indicator: "unread-success" }),
      thread({ status: "error", isUnread: true, indicator: "unread-error" }),
      thread({ status: "error" }),
      thread({}),
      thread({ projectId: "b", indicator: "background-agent" }),
    ],
    new Set(),
  );
  assert.deepEqual(counts.get("project:a"), { working: 1, waiting: 1, done: 1, failed: 2, ready: 0 });
  assert.deepEqual(counts.get("project:b"), { working: 1, waiting: 0, done: 0, failed: 0, ready: 0 });
});

test("counts a thread under the header it is listed under", () => {
  const members = new Map<string, ActivityThread[]>();
  const counts = countActivity(
    [
      thread({ isUnread: true, isHidden: true }),
      thread({ isUnread: true, isArchived: true }),
      thread({ projectId: "personal", isUnread: true }),
      thread({ id: "pin", isPinned: true, isUnread: true }),
      thread({ parentThreadId: "pin", status: "active" }),
      thread({ id: "root", projectId: "b" }),
      thread({ projectId: "a", parentThreadId: "root", status: "error" }),
      thread({ projectId: "a", parentThreadId: "gone", isUnread: true }),
    ],
    new Set(["personal"]),
    members,
  );
  for (const [key, count] of counts) assert.equal(members.get(key)?.length, Object.values(count).reduce((a,b) => a+b));
  assert.equal(members.get("project:b")?.[0]?.parentThreadId, "root");
  assert.deepEqual(Object.fromEntries(counts), {
    threads: { working: 0, waiting: 0, done: 1, failed: 0, ready: 0 },
    pinned: { working: 1, waiting: 0, done: 1, failed: 0, ready: 0 },
    "project:b": { working: 0, waiting: 0, done: 0, failed: 1, ready: 0 },
    "project:a": { working: 0, waiting: 0, done: 1, failed: 0, ready: 0 },
  });
});

test("a row counts itself and the child threads folded under it", () => {
  const threads = [
    thread({ id: "parent", isUnread: true }),
    thread({ id: "child", parentThreadId: "parent", status: "error" }),
    thread({ id: "grandchild", parentThreadId: "child", status: "active" }),
    thread({ id: "pinned child", parentThreadId: "parent", hasPendingInteraction: true, isPinned: true }),
    thread({ id: "read" }),
  ];
  const none = { working: 0, waiting: 0, done: 0, failed: 0, ready: 0 };
  const rows = (...listed: string[]) => Object.fromEntries(rowActivity(threads, (id) => listed.includes(id)));
  assert.deepEqual(rows("parent", "child", "grandchild", "read"), {
    parent: { ...none, done: 1 },
    child: { ...none, failed: 1, ready: 0 },
    grandchild: { ...none, working: 1 },
  });
  assert.deepEqual(rows("parent", "child"), { parent: { ...none, done: 1 }, child: { ...none, failed: 1, working: 1 } });
  assert.deepEqual(rows("parent"), { parent: { ...none, done: 1, failed: 1, working: 1 } });
  assert.deepEqual(rows(), {});
});

test("a pinned child counts as a row of its own, a child of an archived parent too", () => {
  const counts = countActivity(
    [
      thread({ id: "top", isUnread: true }),
      thread({ parentThreadId: "top", isPinned: true, status: "active" }),
      thread({ id: "old", isArchived: true }),
      thread({ parentThreadId: "old", status: "error" }),
      thread({ parentThreadId: "old", status: "error" }),
    ],
    new Set(),
  );
  assert.deepEqual(Object.fromEntries(counts), {
    "project:a": { working: 0, waiting: 0, done: 1, failed: 2, ready: 0 },
    pinned: { working: 1, waiting: 0, done: 0, failed: 0, ready: 0 },
  });
});

test("an unread thread stays working while its background work runs", () => {
  const unread = { isUnread: true, indicator: "unread-success" } as const;
  const idle = { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 };
  const threads = [
    thread({ id: "command", ...unread, activity: { ...idle, backgroundCommands: 1 } }),
    thread({ id: "agent", ...unread, activity: { ...idle, backgroundAgents: 2 } }),
    thread({ id: "finished", ...unread }),
    thread({ id: "asks", ...unread, hasPendingInteraction: true, activity: { ...idle, backgroundCommands: 1 } }),
    thread({ id: "failed", isUnread: true, status: "error", indicator: "unread-error", activity: { ...idle, backgroundAgents: 1 } }),
  ];
  assert.deepEqual(Object.fromEntries([...rowActivity(threads, () => true)].map(([id, counts]) => [id, Object.entries(counts).find(([, count]) => count > 0)?.[0]])), {
    command: "working",
    agent: "working",
    finished: "done",
    asks: "waiting",
    failed: "failed",
  });
  assert.deepEqual(countActivity(threads, new Set()).get("project:a"), { working: 2, waiting: 1, done: 1, failed: 1, ready: 0 });
});

test("a header equals the sum of the dots on its rows, folded or not", () => {
  const threads = [
    thread({ id: "parent", isPinned: true, isUnread: true }),
    thread({ id: "first", parentThreadId: "parent", status: "active" }),
    thread({ id: "second", parentThreadId: "parent", status: "active" }),
    thread({ id: "single", isPinned: true, status: "error" }),
  ];
  const header = countActivity(threads, new Set()).get("pinned");
  assert.deepEqual(header, { working: 2, waiting: 0, done: 1, failed: 1, ready: 0 });
  for (const listed of [["parent", "single"], threads.map(({ id }) => id)])
    assert.deepEqual(sumActivity(rowActivity(threads, (id) => listed.includes(id)).values()), header);
});

test("a thread that ended on a form waits, read or not, and over its background work", () => {
  const activity = { workflows: 0, backgroundAgents: 1, backgroundCommands: 0, planMode: 0 };
  const threads = [thread({ id: "unread", isUnread: true }), thread({ id: "read" }), thread({ id: "busy", activity }), thread({ id: "other", isUnread: true })];
  const counts = countActivity(markAsking(threads, new Set(["unread", "read", "busy"])), new Set());
  assert.deepEqual(counts.get("project:a"), { working: 0, waiting: 3, done: 1, failed: 0, ready: 0 });
});

test("a thread marked ready stays so after it is read, and gives way only to live work", () => {
  const threads = [
    thread({ id: "read" }),
    thread({ id: "unread", isUnread: true, indicator: "unread-success" }),
    thread({ id: "busy", status: "active", runtimeStatus: "active", indicator: "runtime" }),
    thread({ id: "asks", hasPendingInteraction: true }),
    thread({ id: "broke", status: "error" }),
    thread({ id: "archived", isArchived: true }),
    thread({ id: "plain", isUnread: true }),
  ];
  const marked = markReady(threads, new Set(["read", "unread", "busy", "asks", "broke", "archived"]));
  assert.deepEqual(Object.fromEntries(marked.map((each) => [each.id, stateOf(each)])), {
    read: "ready",
    unread: "ready",
    busy: "working",
    asks: "waiting",
    broke: "failed",
    archived: null,
    plain: "done",
  });
  assert.deepEqual(countActivity(marked, new Set()).get("project:a"), { working: 1, waiting: 1, done: 1, failed: 1, ready: 2 });
});

test("counts the threads of a group without children, archived and hidden ones", () => {
  const totals = countThreads(
    [
      thread({ id: "root" }),
      thread({ parentThreadId: "root" }),
      thread({ projectId: "b", parentThreadId: "root" }),
      thread({ isArchived: true }),
      thread({ isHidden: true }),
      thread({ isPinned: true }),
      thread({ parentThreadId: "root", isPinned: true }),
      thread({ projectId: "personal" }),
      // Its parent is not listed, so it is a row of its own.
      thread({ id: "old", projectId: "c", isArchived: true }),
      thread({ projectId: "c", parentThreadId: "old" }),
      thread({ projectId: "empty", isArchived: true }),
    ],
    new Set(["personal"]),
  );
  assert.deepEqual(Object.fromEntries(totals), { "project:a": 1, pinned: 2, threads: 1, "project:c": 1 });
});
