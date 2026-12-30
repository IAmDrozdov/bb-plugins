import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server";

const NOW = Date.UTC(2030, 0, 15, 12);
const RESET = NOW + 90 * 60_000;
const session = (status: string) => ({ providerKey: "primary", label: "Current session", status, resetsAtMs: RESET });

interface Setup {
  providerId?: string;
  category?: string;
  windows?: object[];
  used?: number;
  usage?: "ok" | "fails" | "hangs";
  retry?: boolean;
  status?: "error" | "active";
}

function setup({ providerId = "codex", category = "rate-limit", windows = [], used = 100, usage = "ok", retry = false, status = "error" }: Setup = {}) {
  const state = { retry, usage, failedAt: NOW - 1_000, pruned: false };
  const calls: string[] = [];
  const events = () => [
    { seq: 11, type: "provider/rateLimits/updated", createdAt: state.failedAt, data: { rateLimits: { providerId, kind: "credits", status: "blocked", windows } } },
    { seq: 12, type: "provider/error", createdAt: state.failedAt, data: { message: "Provider error", detail: "Out of credits.", errorInfo: { category } } },
  ];
  const sdk = {
    threads: {
      get: async ({ threadId }: { threadId: string }) => makeThreadResponse({ id: threadId, providerId, status, environmentId: "env1" }),
      events: {
        list: async ({ types, afterSeq = 0, beforeSeq = 1e9, order }: { types: string[]; afterSeq?: number; beforeSeq?: number; order: string }) => {
          const rows = events().filter((row) => !(state.pruned && row.seq === 11) && types.includes(row.type) && row.seq > afterSeq && row.seq < beforeSeq);
          return (order === "desc" ? rows.reverse() : rows).slice(0, 1);
        },
      },
      queuedMessages: { list: async () => (state.retry ? [{ payload: { kind: "retry" } }] : [{ payload: { kind: "inline" } }]) },
    },
    environments: { get: async () => ({ hostId: "h1" }) },
    plugins: {
      callRpc: async ({ method, outputSchema }: { method: string; outputSchema: { parse(value: unknown): unknown } }) => {
        calls.push(method);
        if (state.usage === "fails") throw new Error("offline");
        if (state.usage === "hangs") return new Promise(() => {});
        return outputSchema.parse(
          method.endsWith("listResources")
            ? { resources: [{ id: "other", providerId: "codex", scope: { kind: "host", hostId: "h2" } }, { id: "own", providerId: "codex", scope: { kind: "host", hostId: "h1" } }] }
            : { usage: { status: "ok", windows: [{ kind: "five-hour", usedPercent: used, resetsAt: new Date(RESET).toISOString(), model: null }] } },
        );
      },
    },
  };
  const { bb, harness } = createFakePluginHost({ pluginId: "codex-limits", sdk: sdk as never });
  plugin(bb);
  dispose = () => harness.lifecycle.dispose();
  return {
    state,
    calls,
    harness,
    availability: (threadId = "t1") => harness.behavior.callRpc("provider-retry.v1.availability", { threadId, requestId: "r1" }),
    limits: async (seqs = [12]) => ((await harness.behavior.callRpc("limits", { threadId: "t1", seqs })) as { limits: unknown[] }).limits,
  };
}

let dispose: () => Promise<unknown> = async () => {};
beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ["Date"] }));
afterEach(async () => {
  await dispose();
  vi.useRealTimers();
});

it("gives the reset of the window bb already knows, without reading the usage", async () => {
  const { availability, calls } = setup({ windows: [session("blocked")] });
  expect(await availability()).toEqual({ kind: "blocked", retryAt: RESET });
  expect(calls).toEqual([]);
});

it("reads the usage once for threads that failed before Codex named a window", async () => {
  const { availability, calls } = setup();
  expect(await availability("t1")).toEqual({ kind: "blocked", retryAt: RESET });
  expect(await availability("t2")).toEqual({ kind: "blocked", retryAt: RESET });
  expect(calls).toEqual(["provider-usage.v1.listResources", "provider-usage.v1.getResource"]);
});

it("reads the usage once for threads that fail at the same moment", async () => {
  const { availability, calls } = setup();
  const answers = await Promise.all(["t1", "t2", "t3"].map((id) => availability(id)));
  expect(answers).toEqual(Array(3).fill({ kind: "blocked", retryAt: RESET }));
  expect(calls).toHaveLength(2);
});

it("tells the page to ask again when the usage could not be read", async () => {
  const { limits, harness, state } = setup({ usage: "fails" });
  vi.useFakeTimers({ now: NOW });
  expect(await limits()).toEqual([]);
  await vi.advanceTimersByTimeAsync(19_000);
  expect(harness.realtimeSignals).toEqual([]);
  state.usage = "ok";
  await vi.advanceTimersByTimeAsync(1_500);
  expect(harness.realtimeSignals).toMatchObject([{ channel: "changed", payload: { threadId: "t1" } }]);
  expect(await limits()).toMatchObject([{ seq: 12, resetsAt: RESET }]);
});

it("leaves everything else to bb", async () => {
  expect(await setup({ providerId: "claude-code", windows: [session("blocked")] }).availability()).toEqual({ kind: "not-routed" });
  expect(await setup({ category: "overloaded", windows: [session("blocked")] }).availability()).toEqual({ kind: "not-routed" });
  // The plan has room: Codex really asks for money.
  const paid = setup({ windows: [session("allowed")], used: 40 });
  expect(await paid.availability()).toEqual({ kind: "not-routed" });
  expect(await paid.limits()).toEqual([]);
});

it("never breaks bb's own retry, and tries again after a failed read", async () => {
  const { availability, state } = setup({ usage: "fails" });
  expect(await availability()).toEqual({ kind: "not-routed" });
  state.usage = "ok";
  expect(await availability()).toEqual({ kind: "blocked", retryAt: RESET });
});

it("answers in time when the usage does not come", async () => {
  const { availability } = setup({ usage: "hangs" });
  vi.useFakeTimers({ now: NOW });
  const answer = availability();
  await vi.advanceTimersByTimeAsync(4_100);
  expect(await answer).toEqual({ kind: "not-routed" });
});

it("looks at the usage again a minute later: the account may be another one", async () => {
  const { availability, calls } = setup();
  await availability("t1");
  vi.setSystemTime(NOW + 61_000);
  await availability("t2");
  expect(calls).toHaveLength(4);
});

it("remembers what it read from the usage after a restart", async () => {
  const { availability, harness, state } = setup();
  await availability();
  state.usage = "fails";
  const next = await harness.lifecycle.reload(plugin);
  dispose = () => next.harness.lifecycle.dispose();
  vi.setSystemTime(NOW + 20 * 60_000);
  expect(await next.harness.behavior.callRpc("limits", { threadId: "t1", seqs: [12] })).toMatchObject({ limits: [{ seq: 12, resetsAt: RESET }] });
});

it("keeps the window after bb has deleted the limit event", async () => {
  const { availability, harness, state } = setup({ windows: [session("blocked")] });
  await availability();
  state.pruned = true;
  const next = await harness.lifecycle.reload(plugin);
  dispose = () => next.harness.lifecycle.dispose();
  expect(await next.harness.behavior.callRpc("limits", { threadId: "t1", seqs: [12] })).toMatchObject({ limits: [{ seq: 12, resetsAt: RESET }] });
});

it("tells the page when the user goes on with the thread", async () => {
  const { harness } = setup();
  await harness.behavior.emitThreadEvent("thread.active", { thread: makeThreadResponse({ id: "t1", providerId: "codex" }) });
  await harness.behavior.emitThreadEvent("thread.active", { thread: makeThreadResponse({ id: "t2", providerId: "claude-code" }) });
  expect(harness.realtimeSignals).toMatchObject([{ channel: "changed", payload: { threadId: "t1" } }]);
});

it("does not plan a retry for a window that has opened", async () => {
  const { availability } = setup({ windows: [session("blocked")] });
  vi.setSystemTime(RESET);
  expect(await availability()).toEqual({ kind: "not-routed" });
});

it("tells the page whether the thread goes on by itself", async () => {
  const { limits, state } = setup({ windows: [session("blocked")] });
  const limit = { seq: 12, window: "five-hour", resetsAt: RESET, said: "Out of credits." };
  // Provider retry may still be deciding.
  expect(await limits()).toEqual([{ ...limit, next: "none" }]);
  vi.setSystemTime(NOW + 10_000);
  expect(await limits()).toEqual([{ ...limit, next: "manual" }]);
  state.retry = true;
  expect(await limits([12, 11, 99])).toEqual([{ ...limit, next: "waiting" }]);
});

it("does not ask for a manual step in a thread that works again", async () => {
  const { limits } = setup({ windows: [session("blocked")], status: "active" });
  vi.setSystemTime(NOW + 10_000);
  expect(await limits()).toMatchObject([{ next: "none" }]);
});

it("does not explain an old error by the usage of now", async () => {
  const { limits, state, calls } = setup();
  state.failedAt = NOW - 60 * 60_000;
  expect(await limits()).toEqual([]);
  expect(calls).toEqual([]);
});
