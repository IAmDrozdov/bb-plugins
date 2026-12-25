// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { assignSlots, createUsageChart, type ChartInput } from "./usage-chart";

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((step) => {
    step(performance.now() + 2000);
    return 1;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const projects = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, name: `Проект ${i}` }));
/** A day of threads given as project, tokens and sessions. */
function draw(...days: [string, number, number?][][]) {
  const root = document.createElement("div");
  const chart = createUsageChart(root, { onOpen: vi.fn(), onMetric: vi.fn(), onShift: vi.fn() });
  Object.defineProperties(root.querySelector(".ut-plot")!, { clientWidth: { value: 800 }, clientHeight: { value: 300 } });
  const entities: ChartInput["entities"] = new Map();
  const list = days.map((threads, d) => ({
    day: `2026-12-${15 + d}`,
    tokens: threads.reduce((sum, [, tokens]) => sum + tokens, 0),
    pct: null,
    sessions: threads.map(([project, tokens, count = 1], i) => {
      const id = `${d}-${i}`;
      entities.set(id, { name: `Тред ${id}`, short: id, app: "bb", project });
      return { id, tokens, pct: null, count };
    }),
  }));
  chart.update({ key: "k", days: list, entities, projects, today: "2026-12-16", canForward: false }, true);
  const column = (day: number) =>
    Array.from(root.querySelectorAll(`[data-r="overview"] > g:nth-child(${day + 1}) path`), (path) => path.getAttribute("class"));
  const legend = () => Array.from(root.querySelectorAll(".ut-key span"), (entry) => entry.textContent);
  return { root, column, legend };
}

it("stacks a day by project, however many threads it has, in one color per project on every day", () => {
  const { column, legend } = draw(
    [["p1", 30], ["p0", 10], ...Array.from({ length: 40 }, (): [string, number] => ["p1", 5])],
    [["p1", 90], ["p3", 5]],
  );
  expect(column(0)).toEqual(["fill-blue-500", "fill-orange-500"]);
  expect(column(1)).toEqual(["fill-orange-500", "fill-violet-500"]);
  expect(legend()).toEqual(["Проект 0", "Проект 1", "Проект 3", "Прочее"]);
});

it("leaves a project past the palette pale, and names it in the day's tooltip", () => {
  const { root, column, legend } = draw([["p0", 60, 3], ["p11", 40]]);
  expect(column(0)).toEqual(["fill-blue-500", "ut-rest"]);
  expect(legend()).toEqual(["Проект 0", "Прочее"]);
  const day = root.querySelector(".ut-targets button")!;
  day.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
  const tip = root.querySelector(".ut-tip")!;
  expect(tip.querySelector("strong")!.textContent).toBe("15 декабря · 4 сессии");
  expect(Array.from(tip.querySelectorAll(".ut-row"), (row) => row.textContent)).toEqual(["Проект 060%", "Проект 1140%"]);
});

it("keeps a project's color when the days shown change", () => {
  const before = new Map<string, number>();
  const ids = (...names: string[]) => names.map((id) => ({ id }));
  expect([...assignSlots(ids("a", "b", "c"), before)]).toEqual([["a", 0], ["b", 1], ["c", 2]]);
  expect(Object.fromEntries(assignSlots(ids("d", "c", "b"), before))).toEqual({ d: 0, c: 2, b: 1 });
  // Two that had the same slot at different times: the bigger one keeps it.
  expect(Object.fromEntries(assignSlots(ids("a", "d"), before))).toEqual({ a: 0, d: 1 });
  expect(assignSlots(projects, new Map()).size).toBe(10);
});

it("opens a day as its threads side by side by project, in the project's color", () => {
  const { root } = draw([["p2", 50], ["p0", 20, 4], ["p0", 30]]);
  root.querySelector<HTMLButtonElement>(".ut-targets button")!.click();
  expect(Array.from(root.querySelectorAll('[data-r="moving"] path'), (path) => path.getAttribute("class"))).toEqual([
    "fill-blue-500",
    "fill-blue-500",
    "fill-emerald-500",
  ]);
  expect(Array.from(root.querySelectorAll(".ut-sessions span"), (name) => name.textContent)).toEqual(["0-2", "0-1", "0-0"]);
  expect(root.querySelector(".ut-summary")!.textContent).toContain("6 сессий");
  expect(root.querySelector(".ut-list")!.textContent).toContain("Проект 0 · 20 токенов · 4 сессии вместе с дочерними");
});
