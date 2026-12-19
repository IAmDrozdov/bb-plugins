import { expect, it } from "vitest";
import { paint } from "./usage-chart";

const day = (...sessions: [string, number][]) => ({ sessions: sessions.map(([id, tokens]) => ({ id, tokens })) });

it("colors each day's main sessions and keeps a session's color across days", () => {
  const [first, second, third] = paint([day(["a", 60], ["b", 40]), day(["c", 80], ["a", 20]), day(["d", 100])]);
  expect(second?.get("a")).toBe(first?.get("a"));
  expect(second?.get("c")).not.toBe(second?.get("a"));
  expect(first?.get("b")).not.toBe(first?.get("a"));
  // A session on no common day with another may reuse its color.
  expect(third?.get("d")).toBe(0);
});

it("leaves a session grey on a day where it is small", () => {
  const [big, small] = paint([day(["a", 90], ["b", 10]), day(["c", 99], ["a", 1])]);
  expect(big?.has("a")).toBe(true);
  expect(small?.has("a")).toBe(false);
  // Its color stays free on that day.
  expect(small?.get("c")).toBe(big?.get("a"));
});

it("leaves sessions grey when the palette is spent on their day", () => {
  const [busy] = paint([day(...Array.from({ length: 10 }, (_, i): [string, number] => [`s${i}`, 100 - i]))]);
  expect(busy?.size).toBe(7);
  expect(busy?.has("s8")).toBe(false);
});
