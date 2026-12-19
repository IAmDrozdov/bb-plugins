import assert from "node:assert/strict";
import { test } from "node:test";
import { untilReset, usageProblem, windowLabel } from "../usage.ts";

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
