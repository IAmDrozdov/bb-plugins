// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { createUsageChart } from "./usage-chart";

it("keeps every session reachable by name, including the merged bar, and clears the list on return", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const root = document.createElement("div");
  const open = vi.fn();
  const chart = createUsageChart(root, { onOpen: open, onMetric: vi.fn(), onShift: vi.fn() });
  const plot = root.querySelector(".ut-plot")!;
  Object.defineProperties(plot, { clientWidth: { value: 280 }, clientHeight: { value: 220 } });
  const sessions = Array.from({ length: 15 }, (_, i) => ({ id: String(i), tokens: 100 - i, pct: null, count: 1 }));
  const today = "2026-12-16";
  const entities = new Map(sessions.map(({ id }) => [id, { name: "<title>" + id, short: id, app: "bb", project: "p" }]));
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { cb(performance.now() + 2000); return 1; });
  try {
    chart.update({ key: today, today, entities, projects: [{ id: "p", name: "acme-web" }], canForward: false, days: [
      { day: "2026-12-15", tokens: 0, pct: null, sessions: [] },
      { day: today, tokens: 1395, pct: null, sessions },
    ] }, true);
    const list = root.querySelector<HTMLElement>(".ut-list")!;
    expect(list.hidden).toBe(true);
    root.querySelector<HTMLButtonElement>(".ut-targets button")!.click();
    expect(root.querySelector(".ut-summary")!.textContent).toBe("За этот день сессий нет.");
    expect(list.childElementCount).toBe(0);
    root.querySelector<HTMLButtonElement>('[data-r="next"]')!.click();
    expect(list.hidden).toBe(false);
    expect(list.querySelectorAll("button")).toHaveLength(15);
    expect(list.querySelector("title")).toBeNull();
    expect(list.textContent).toContain("<title>14");
    list.querySelector<HTMLButtonElement>("details button:last-child")!.click();
    expect(open).toHaveBeenCalledWith("14");
    root.querySelector<HTMLButtonElement>(".ut-back")!.click();
    expect(list.hidden).toBe(true);
  } finally {
    chart.destroy();
    frame.mockRestore();
    vi.unstubAllGlobals();
  }
});
