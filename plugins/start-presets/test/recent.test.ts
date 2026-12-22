import assert from "node:assert/strict";
import { test } from "node:test";
import { ago, needsOlderArchived, recentThreads, type RecentThread } from "../recent.ts";

const HOUR = 60 * 60_000;
const now = Date.parse("2026-12-14T12:00:00Z");
const thread = (id: string, hoursAgo: number, over: Partial<RecentThread> = {}): RecentThread => ({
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
  ...over,
});
const ids = (threads: RecentThread[]) => recentThreads(threads, now).map(({ thread: { id } }) => id);

test("lists what worked in the last day, latest first, archived or not", () => {
  assert.deepEqual(
    ids([
      thread("morning", 5),
      thread("archived", 2, { isArchived: true, archivedAt: now - HOUR }),
      thread("yesterday", 23.9),
      thread("old", 24),
      thread("hidden", 1, { isHidden: true }),
    ]),
    ["archived", "morning", "yesterday"],
  );
});

test("archiving an old thread today does not make it recent", () => {
  assert.deepEqual(ids([thread("old", 40, { isArchived: true, archivedAt: now - HOUR })]), []);
});

test("a thread at work counts as now, however long ago its turn began", () => {
  const running = thread("running", 30, { status: "active", runtimeStatus: "active" });
  assert.deepEqual(recentThreads([thread("just", 0.1), running], now).map(({ thread: { id }, at }) => [id, at])[0], ["running", now]);
});

test("asks for older archived threads until one was archived before the window", () => {
  const today = thread("a", 2, { isArchived: true, archivedAt: now - HOUR });
  assert.equal(needsOlderArchived([thread("live", 1), today], now), true);
  assert.equal(needsOlderArchived([today, thread("b", 30, { isArchived: true, archivedAt: now - 25 * HOUR })], now), false);
});

test("says the age in minutes, then in hours, then in days", () => {
  assert.equal(ago(now - 20_000, now), "now");
  assert.equal(ago(now - 59 * 60_000, now), "59m");
  assert.equal(ago(now - HOUR, now), "1h");
  assert.equal(ago(now - 23.9 * HOUR, now), "23h");
  assert.equal(ago(now - 24 * HOUR, now), "1d");
  assert.equal(ago(now - 216 * HOUR, now), "9d");
});
