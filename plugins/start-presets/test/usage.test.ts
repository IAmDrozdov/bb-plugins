import assert from "node:assert/strict";
import { test } from "node:test";
import { dollars, fromReading, grokSpend, pickResource, untilReset, usageProblem, windowLabel, windowValue } from "../usage.ts";

const now = Date.parse("2026-12-14T10:00:00Z");

test("says how long until the reset", () => {
  assert.equal(untilReset("2026-12-18T01:00:00Z", now), "3d 15h");
  assert.equal(untilReset("2026-12-16T10:00:00Z", now), "2d");
  assert.equal(untilReset("2026-12-14T12:05:00Z", now), "2h 5m");
  assert.equal(untilReset("2026-12-14T10:07:00Z", now), "7m");
  assert.equal(untilReset("2026-12-14T09:00:00Z", now), null);
  assert.equal(untilReset(null, now), null);
});

test("names a window by its period, a model's window by the model", () => {
  const window = { label: "Weekly limit", usedPercent: 1, resetsAt: null, kind: "weekly" };
  assert.equal(windowLabel(window), "7d");
  assert.equal(windowLabel({ ...window, label: "Fable", model: "fable" }), "7d · Fable");
  assert.equal(windowLabel({ ...window, label: "Credits", kind: "custom" }), "Credits");
});

test("missing limits are named, never shown as zero", () => {
  assert.equal(usageProblem({ status: "ok", windows: [] }), "Провайдер не сообщает лимиты");
  assert.equal(usageProblem({ status: "not_installed", windows: [] }), "Провайдер не установлен");
  assert.equal(usageProblem({ status: "ok", windows: [{ label: "x", usedPercent: 0, resetsAt: null }] }), null);
});

test("missing limits are not hidden by a spend row, and a spend row alone is enough", () => {
  const spend = { usedUsdCents: 1250, resetsAt: null };
  assert.equal(usageProblem({ status: "ok", windows: [], spend }), null);
  assert.equal(usageProblem({ status: "error", windows: [], spend }), "Не удалось получить лимиты");
});

test("picks the provider's resource on the given machine first", () => {
  const resources = [
    { id: "a", providerId: "codex", scope: { hostId: "host_1" } },
    { id: "b", providerId: "acp-claude", scope: { hostId: "host_2" } },
    { id: "c", providerId: "acp-claude", scope: { hostId: "host_1" } },
  ];
  assert.equal(pickResource(resources, "acp-claude", "host_1")?.id, "c");
  assert.equal(pickResource(resources, "acp-claude", "host_9")?.id, "b");
  assert.equal(pickResource(resources, "acp-claude", null)?.id, "b");
  assert.equal(pickResource(resources, "claude-code", "host_1"), null);
});

test("a source's reading keeps windows, money and status", () => {
  const usage = fromReading({
    usage: {
      status: "ok",
      windows: [
        { id: "0", kind: "five-hour", label: "Current session", usedPercent: 100, resetsAt: "2026-12-14T12:00:00Z", model: null, cost: null },
        { id: "1", kind: "custom", label: "Pay as you go", usedPercent: 25, resetsAt: null, model: null, cost: { usedUsdCents: 1250, limitUsdCents: 5000 } },
      ],
    },
  });
  assert.equal(usage.status, "ok");
  assert.deepEqual(usage.windows.map(windowLabel), ["5h", "Pay as you go"]);
  assert.deepEqual(usage.windows.map(windowValue), ["100%", "$12.50 / $50"]);
  assert.deepEqual(fromReading({ usage: { status: "unauthenticated" } }), { status: "unauthenticated", windows: [] });
});

test("grok spend shows only when no limit puts it in a window already", () => {
  const reply = (payAsYouGo: object | null) => ({ status: "ok", plan: "Team", usedPercent: 10, resetsAt: "2026-12-30T00:00:00Z", payAsYouGo });
  assert.deepEqual(grokSpend(reply({ mode: "noPersonalLimit", usedCents: 12_000 })), { usedUsdCents: 12_000, resetsAt: "2026-12-30T00:00:00Z" });
  assert.equal(grokSpend(reply({ usedCents: 12_000, limitCents: 50_000 })), null);
  assert.equal(grokSpend(reply({ usedCents: 0 })), null);
  assert.equal(grokSpend(reply(null)), null);
  assert.equal(grokSpend({ status: "unauthenticated" }), null);
  assert.equal(grokSpend("not json"), null);
});

test("dollars keep cents unless the amount is whole and asked to drop them", () => {
  assert.equal(dollars(12_345), "$123.45");
  assert.equal(dollars(5000), "$50.00");
  assert.equal(dollars(5000, false), "$50");
  assert.equal(dollars(123_456_78), "$123,456.78");
});
