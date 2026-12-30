import { expect, test } from "vitest";
import { limitLevel, limitOf, parseLimits, type LimitWindow } from "../limits";

const NOW = new Date(2030, 0, 15, 12, 0).getTime();
const today = new Date(2030, 0, 15, 15, 37).toISOString();
const later = new Date(2030, 0, 20, 9, 0).toISOString();
const session: LimitWindow = { label: "Current session", kind: "five-hour", usedPercent: 40, resetsAt: today };
const week: LimitWindow = { label: "Weekly limit", kind: "weekly", usedPercent: 71.6, resetsAt: later, model: null };
const family: LimitWindow = { label: "Fable", kind: "weekly", usedPercent: 90, resetsAt: later, model: "fable" };

test("the fullest window that counts for the model is the limit", () => {
  expect(limitOf([session, week, family], "claude-opus-9", NOW)).toEqual({ percent: 72, text: "72 % · неделя, сброс 20 янв." });
  expect(limitOf([session, week, family], "claude-fable-9", NOW)).toEqual({ percent: 90, text: "90 % · Fable, сброс 20 янв." });
  expect(limitOf([{ ...session, usedPercent: 100 }, week], "gpt-9", NOW)).toEqual({ percent: 100, text: "100 % · 5 часов, сброс 15:37" });
});

test("a cap on money and a window that has started anew do not count", () => {
  const money = { label: "Extra usage", usedPercent: 99, resetsAt: null, cost: { usedUsdCents: 99, limitUsdCents: 100 } };
  const past = { ...session, usedPercent: 100, resetsAt: new Date(NOW - 1).toISOString() };
  expect(limitOf([money, past, week], undefined, NOW)!.percent).toBe(72);
  expect(limitOf([money, past], undefined, NOW)).toBeNull();
  expect(limitOf([], undefined, NOW)).toBeNull();
  expect(limitOf(null, undefined, NOW)).toBeNull();
});

test("a window without a kind goes by its name, one without a reset says none", () => {
  expect(limitOf([{ label: "Monthly usage", usedPercent: 14, resetsAt: later }], "x", NOW)!.text).toBe("14 % · месяц, сброс 20 янв.");
  expect(limitOf([{ label: "Tokens", usedPercent: 130, resetsAt: null }], "x", NOW)).toEqual({ percent: 100, text: "100 % · Tokens" });
});

test("a group of models counts each of them, a label alone tells the window", () => {
  const group = { ...week, label: "Claude and GPT models: Weekly Limit", model: "Claude and GPT", usedPercent: 99 };
  expect(["claude-opus-9", "gpt-9", "gemini-9"].map((model) => limitOf([group, session], model, NOW)!.percent)).toEqual([99, 99, 40]);
  const names = ["Weekly usage", "Daily usage"].map((label) => limitOf([{ label, usedPercent: 14, resetsAt: null }], "x", NOW)!.text);
  expect(names).toEqual(["14 % · неделя", "14 % · день"]);
});

test("it turns orange and red where bb's own card of limits does", () => {
  expect([79, 80, 94, 95].map(limitLevel)).toEqual(["low", "high", "high", "full"]);
});

test("what another plugin says is taken only in the known shape", () => {
  expect(parseLimits(JSON.stringify([week, { label: "x" }, null]))).toEqual([week]);
  expect(parseLimits("[]")).toEqual([]);
  for (const text of [null, "", "{", "{}"]) expect(parseLimits(text)).toBeNull();
});
