import { expect, it } from "vitest";
import { legend, median, stepOf, tokenText, valueOf, weeksTo } from "./heat";

it("puts a value on its step, the bound itself on the upper one", () => {
  expect([0, 1, 49e6, 50e6, 399e6, 1e9].map((value) => stepOf(value, "tokens", "claude-code"))).toEqual([0, 1, 1, 2, 3, 5]);
  expect(stepOf(50e6, "tokens", "codex")).toBe(4);
  expect(legend("tokens", "claude-code")).toEqual(["< 50M", "50M+", "150M+", "400M+", "1B+"]);
});

it("lays out weeks from Monday and stops at today", () => {
  const weeks = weeksTo("2026-12-16", 53);
  expect(weeks).toHaveLength(53);
  expect(weeks[0]![0]).toBe("2025-12-15");
  expect(weeks.at(-1)).toEqual(["2026-12-14", "2026-12-15", "2026-12-16"]);
  expect(weeksTo("2026-12-20", 1)[0]).toHaveLength(7);
});

it("tells a missing split from an empty day, and writes numbers short", () => {
  expect(valueOf(undefined, "messages")).toBe(0);
  expect(valueOf({ day: "2026-12-16", tokens: 5, sessions: 1, detail: null }, "messages")).toBeNull();
  expect([1_340_000_000, 999_900_000, 120_400_000, 2_300_000, 40_000].map(tokenText)).toEqual(["1,3B", "1B", "120M", "2,3M", "40K"]);
  expect([median([]), median([3, 1, 2]), median([1, 2, 3, 10])]).toEqual([0, 2, 2.5]);
});
