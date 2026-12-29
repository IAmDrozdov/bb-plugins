import { expect, test } from "vitest";
import { isAtWork, type SidebarThread } from "../at-work";

const thread = (over: Partial<SidebarThread> = {}): SidebarThread => ({ status: "idle", runtimeStatus: "idle", isArchived: false, activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 }, ...over });

test("a turn or background work counts, an archived thread does not", () => {
  expect(isAtWork(thread())).toBe(false);
  expect(isAtWork(thread({ status: "active" }))).toBe(true);
  expect(isAtWork(thread({ activity: { ...thread().activity, backgroundCommands: 1 } }))).toBe(true);
  expect(isAtWork(thread({ status: "active", isArchived: true }))).toBe(false);
});
