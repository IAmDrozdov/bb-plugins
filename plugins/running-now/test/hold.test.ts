import { expect, test } from "vitest";
import { author, judge, type Ask, type HoldState } from "../hold";

const ask = (over: Partial<Ask> = {}): Ask => ({ threadId: "a", initiator: "system", senderThreadId: null, queued: [], ...over });
const one: HoldState = { paused: new Map([["a", { pausedAt: 100 }]]), quiet: null };
const all: HoldState = { paused: new Map([["a", { pausedAt: 100 }]]), quiet: { since: 100, released: new Set(["mine"]) } };

test("one paused thread waits, the others go on", () => {
  expect(judge(one, ask())).toBe("wait");
  expect(judge(one, ask({ initiator: "agent", senderThreadId: "b" }))).toBe("wait");
  expect(judge(one, ask({ threadId: "b" }))).toBe("proceed");
});

test("with everything on pause a new automatic start waits too", () => {
  expect(judge(all, ask({ threadId: "new" }))).toBe("wait");
  expect(judge(all, ask({ threadId: "new", initiator: "agent", senderThreadId: "b" }))).toBe("wait");
});

test("the user's own message takes a thread off the pause", () => {
  expect(judge(one, ask({ initiator: "user" }))).toBe("release");
  expect(judge(all, ask({ threadId: "new", initiator: "user" }))).toBe("release");
  expect(judge(all, ask({ threadId: "mine" }))).toBe("proceed");
});

test("what the user queued before the pause waits with the rest", () => {
  expect(judge(one, ask({ initiator: "user", queued: [{ initiator: "user", createdAt: 90 }] }))).toBe("wait");
  expect(judge(one, ask({ initiator: "mixed", queued: [{ initiator: "system", createdAt: 90 }, { initiator: "user", createdAt: 110 }] }))).toBe("release");
});

test("a thread the user works in may start others, but not wake a paused one", () => {
  expect(judge(all, ask({ threadId: "new", initiator: "agent", senderThreadId: "mine" }))).toBe("release");
  expect(judge(all, ask({ threadId: "a", initiator: "agent", senderThreadId: "mine" }))).toBe("wait");
});

test("what an automation sends is not the user's own message", () => {
  expect(judge(one, ask({ initiator: author("user", "automations") }))).toBe("wait");
  expect(judge(all, ask({ threadId: "new", initiator: author("user", "automations") }))).toBe("wait");
  expect(judge(one, ask({ initiator: author("user", null) }))).toBe("release");
  // A click in another plugin sends for the user.
  expect(judge(one, ask({ initiator: author("user", "bulk-reply") }))).toBe("release");
});
