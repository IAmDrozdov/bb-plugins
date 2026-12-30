import assert from "node:assert/strict";
import { test } from "node:test";
import { markAsking, type ActivityThread } from "../activity.ts";
import { dockReport, isDockMode, reportLast } from "../dock.ts";

const thread = (id: string, over: Partial<ActivityThread> = {}): ActivityThread => ({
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
  ...over,
});

const threads = markAsking(
  [
    thread("read"),
    thread("question", { status: "active", hasPendingInteraction: true, indicator: "waiting-for-input" }),
    thread("form-read"),
    thread("form-unread", { isUnread: true, indicator: "unread-success" }),
    thread("finished", { isUnread: true, indicator: "unread-success" }),
    thread("failed", { status: "error", isUnread: true, indicator: "unread-error" }),
    thread("failed-read", { status: "error" }),
    thread("to-push", { isUnread: true, isReady: true, indicator: "unread-success" }),
    thread("working", { status: "active", isUnread: true, indicator: "runtime" }),
    thread("background", { isUnread: true, indicator: "unread-success", activity: { workflows: 0, backgroundAgents: 1, backgroundCommands: 0, planMode: 0 } }),
    thread("hidden", { isUnread: true, isHidden: true }),
    thread("archived", { hasPendingInteraction: true, isArchived: true }),
  ],
  new Set(["form-read", "form-unread"]),
);
const counted = (mode: Parameters<typeof dockReport>[1]) => dockReport(threads, mode).pendingThreadIds;

test("counts threads that wait for the user and unread ones, each once", () => {
  assert.deepEqual(counted("all"), ["question", "form-read", "form-unread", "finished", "failed", "to-push"]);
});

test("counts only one of the two kinds, or nothing", () => {
  assert.deepEqual(counted("waiting"), ["question", "form-read", "form-unread"]);
  assert.deepEqual(counted("unread"), ["form-unread", "finished", "failed", "to-push"]);
  assert.deepEqual(counted("off"), []);
});

test("never asks bb for its dot", () => {
  for (const mode of ["all", "waiting", "unread", "off"] as const) assert.deepEqual(dockReport(threads, mode).unreadThreadIds, []);
});

test("knows its modes", () => {
  assert.equal(isDockMode("all"), true);
  for (const value of ["toString", "", undefined, 1]) assert.equal(isDockMode(value), false);
});

test("reports after bb's own report of the same render, and again later", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: string[] = [];
  reportLast(() => sent.push("ours"));
  sent.push("bb");
  await Promise.resolve();
  assert.deepEqual(sent, ["bb", "ours"]);
  sent.push("bb, late");
  t.mock.timers.tick(3000);
  assert.equal(sent.at(-1), "ours");
  const { length } = sent;
  t.mock.timers.tick(60_000);
  assert.equal(sent.length, length);
});

test("a newer report cancels the older one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: number[] = [];
  reportLast(() => sent.push(1))();
  reportLast(() => sent.push(2));
  await Promise.resolve();
  t.mock.timers.tick(5000);
  assert.deepEqual([...new Set(sent)], [2]);
});
