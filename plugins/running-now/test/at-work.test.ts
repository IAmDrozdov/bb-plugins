import { expect, test } from "vitest";
import { isAtWork, isWaiting, type AskingThread, type SidebarThread } from "../at-work";

const thread = (over: Partial<SidebarThread> = {}): SidebarThread => ({ status: "idle", runtimeStatus: "idle", isArchived: false, activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 }, ...over });

test("a turn or background work counts, an archived thread does not", () => {
  expect(isAtWork(thread())).toBe(false);
  expect(isAtWork(thread({ status: "active" }))).toBe(true);
  expect(isAtWork(thread({ activity: { ...thread().activity, backgroundCommands: 1 } }))).toBe(true);
  expect(isAtWork(thread({ status: "active", isArchived: true }))).toBe(false);
});

test("a question, an approval or a form waits for the user, one of an archived or hidden thread does not", () => {
  const asks = (over: Partial<AskingThread>, forms: string[] = []) => isWaiting({ id: "thr_aaaa", hasPendingInteraction: false, indicator: "none", isArchived: false, isHidden: false, ...over }, new Set(forms));
  expect([asks({}), asks({}, ["thr_bbbb"]), asks({ hasPendingInteraction: true, isArchived: true }), asks({ hasPendingInteraction: true, isHidden: true })]).toEqual([false, false, false, false]);
  expect([asks({ hasPendingInteraction: true }), asks({ indicator: "waiting-for-input" }), asks({}, ["thr_aaaa"])]).toEqual([true, true, true]);
});
