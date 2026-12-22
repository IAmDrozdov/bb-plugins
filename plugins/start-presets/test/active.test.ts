import assert from "node:assert/strict";
import { test } from "node:test";
import { activeRows, hasFolded, type ActiveThread } from "../active.ts";
import { markReady } from "../activity.ts";

const HOUR = 60 * 60_000;
const now = Date.parse("2026-12-14T12:00:00Z");
const thread = (id: string, hoursAgo: number, over: Partial<ActiveThread> = {}): ActiveThread => ({
  id,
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
  archivedAt: null,
  latestAttentionAt: now - hoursAgo * HOUR,
  experimental_statusChangedAt: now - hoursAgo * HOUR,
  lastReadAt: null,
  ...over,
});
const working = { status: "active", runtimeStatus: "active" } as const;
const rows = (threads: ActiveThread[], asking: ReadonlySet<string> = new Set()) => activeRows(threads, asking, now);
const ids = (threads: ActiveThread[], asking?: ReadonlySet<string>) => rows(threads, asking).map(({ thread: { id } }) => id);

test("waiting, failed, done and working come first, then what was touched in the last day", () => {
  assert.deepEqual(
    ids([
      thread("read", 2, { lastReadAt: now - HOUR }),
      thread("busy", 3, working),
      thread("done", 1, { isUnread: true }),
      thread("broken", 5, { status: "error" }),
      thread("asks", 6, { hasPendingInteraction: true }),
      thread("stale", 30, { lastReadAt: now - 25 * HOUR }),
      thread("hidden", 1, { isHidden: true, isUnread: true }),
      thread("archived", 1, { isArchived: true, archivedAt: now, isUnread: true }),
    ]),
    ["asks", "broken", "done", "busy", "read"],
  );
});

test("a thread that ended on an unanswered form waits for the user", () => {
  assert.deepEqual(ids([thread("done", 1, { isUnread: true }), thread("form", 2, { isUnread: true })], new Set(["form"])), ["form", "done"]);
});

test("a child folds into its parent's row, which takes the child's most urgent state", () => {
  const [row, ...rest] = rows([thread("parent", 3, { lastReadAt: now - 2 * HOUR }), thread("child", 1, { parentThreadId: "parent", hasPendingInteraction: true })]);
  assert.equal(rest.length, 0);
  assert.equal(row?.thread.id, "parent");
  assert.equal(row?.state, "waiting");
  assert.deepEqual(row?.counts, { working: 0, waiting: 1, done: 0, failed: 0, ready: 0 });
  assert.equal(row !== undefined && hasFolded(row), true);
});

test("a pinned child and a child of an archived parent are rows of their own", () => {
  assert.deepEqual(
    ids([
      thread("parent", 1, { isArchived: true, archivedAt: now }),
      thread("orphan", 1, { parentThreadId: "parent", isUnread: true }),
      thread("root", 2, { isUnread: true }),
      thread("pinned", 3, { parentThreadId: "root", isPinned: true, isUnread: true }),
    ]),
    ["orphan", "root", "pinned"],
  );
});

test("working rows: the latest started first", () => {
  assert.deepEqual(
    ids([thread("early", 3, working), thread("late", 0.5, working), thread("middle", 1, { activity: { workflows: 0, backgroundAgents: 1, backgroundCommands: 0, planMode: 0 } })]),
    ["late", "middle", "early"],
  );
});

test("reading a thread counts as touching it, and a row takes the latest touch of its children", () => {
  const list = rows([
    thread("worked", 2),
    thread("read", 10, { lastReadAt: now - HOUR }),
    thread("parent", 20),
    thread("child", 0.5, { parentThreadId: "parent" }),
  ]);
  assert.deepEqual(list.map(({ thread: { id }, at }) => [id, (now - at) / HOUR]), [["parent", 0.5], ["read", 1], ["worked", 2]]);
});

test("a thread marked ready keeps its row however old it is, after the working ones", () => {
  const threads = markReady([thread("old", 200), thread("ready", 200), thread("busy", 1, working), thread("idle", 2)], new Set(["ready"]));
  assert.deepEqual(rows(threads).map(({ thread: { id }, state }) => [id, state]), [
    ["busy", "working"],
    ["ready", "ready"],
    ["idle", "idle"],
  ]);
});
