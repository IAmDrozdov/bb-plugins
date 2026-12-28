// Sparkline geometry, the time axis, search over the launch tree, and the treemap layout.
import { describe, expect, it } from "vitest";
import type { SystemNode } from "./server";
import { ceilingFor, findInTree, nearestSample, ofCores, position, SAMPLE_MS, sparkPath, WINDOW_MS } from "./system-chart";
import { squarify } from "./treemap";

describe("the axis", () => {
  it("places samples by time, the newest at the right edge", () => {
    const end = 1_000_000;
    expect(position(end, end)).toBe(1);
    expect(position(end - WINDOW_MS / 2, end)).toBe(0.5);
    expect(position(end - WINDOW_MS * 2, end)).toBe(0);
  });

  it("finds the sample nearest to a point", () => {
    const end = 1_000_000;
    const samples = [end - 3 * SAMPLE_MS, end - 2 * SAMPLE_MS, end - SAMPLE_MS, end];
    expect(nearestSample(samples, 1)).toBe(3);
    expect(nearestSample(samples, 0)).toBe(0);
    expect(nearestSample(samples, 1 - (2 * SAMPLE_MS) / WINDOW_MS + 0.0001)).toBe(1);
    expect(nearestSample([], 0.5)).toBeNull();
  });

  it("tops the chart at a whole number of cores, at least one", () => {
    expect(ceilingFor([])).toBe(100);
    expect(ceilingFor([40, 100])).toBe(100);
    expect(ceilingFor([101])).toBe(200);
    expect(ceilingFor([350, NaN])).toBe(400);
  });

  it("says «ядра» after one and «ядер» otherwise", () => {
    expect(ofCores(1)).toBe("из 1 ядра");
    expect(ofCores(21)).toBe("из 21 ядра");
    expect(ofCores(11)).toBe("из 11 ядер");
    expect(ofCores(14)).toBe("из 14 ядер");
  });
});

describe("sparkPath", () => {
  const end = 1_000_000;
  it("draws one curve and closes the area under it", () => {
    const { line, area } = sparkPath([end - SAMPLE_MS, end], [0, 100], 100);
    expect(line.match(/M/g)).toHaveLength(1);
    expect(line.endsWith("1000.0,12.0")).toBe(true);
    expect(area.endsWith("Z")).toBe(true);
  });

  it("breaks the line where sampling paused", () => {
    const { line } = sparkPath([end - 60_000, end - 55_000, end - SAMPLE_MS, end], [1, 1, 1, 1], 100);
    expect(line.match(/M/g)).toHaveLength(2);
  });

  it("draws a quiet row flat and an empty chart as nothing", () => {
    expect(sparkPath([end - SAMPLE_MS, end], null, 100).line).toContain(",92.0");
    expect(sparkPath([], null, 100)).toEqual({ line: "", area: "" });
  });
});

const node = (key: string, name: string, children: SystemNode[] = [], pid: number | null = null): SystemNode => ({
  key,
  name,
  via: null,
  pid,
  count: 1,
  cpu: 0,
  mem: 0,
  gpu: null,
  children,
});

it("findInTree shows matches with their ancestors unfolded", () => {
  const tree = [node("g:Editor", "Editor", [node("p:2", "agent", [node("p:3", "acme-mcp", [], 4242)])]), node("g:cron", "cron")];
  expect(findInTree(tree, "  ")).toBeNull();
  const byName = findInTree(tree, "ACME")!;
  expect([...byName.hits]).toEqual(["p:3"]);
  expect([...byName.expanded].sort()).toEqual(["g:Editor", "p:2"]);
  expect(byName.shown.has("g:cron")).toBe(false);
  expect([...findInTree(tree, "424")!.hits]).toEqual(["p:3"]);
});

describe("squarify", () => {
  it("fills the box with areas in proportion, in the given order", () => {
    const values = [6, 6, 4, 3, 2, 2, 1];
    const rects = squarify(values, 600, 400);
    const total = values.reduce((sum, value) => sum + value, 0);
    rects.forEach((rect, index) => {
      expect(rect.width * rect.height).toBeCloseTo((values[index]! / total) * 600 * 400, 3);
      expect(rect.x).toBeGreaterThanOrEqual(-1e-9);
      expect(rect.y).toBeGreaterThanOrEqual(-1e-9);
      expect(rect.x + rect.width).toBeLessThanOrEqual(600 + 1e-6);
      expect(rect.y + rect.height).toBeLessThanOrEqual(400 + 1e-6);
    });
    // Squarified: no sliver thinner than a sixth of its length here.
    for (const rect of rects) expect(Math.max(rect.width / rect.height, rect.height / rect.width)).toBeLessThan(6);
  });

  it("gives empty boxes when there is nothing to lay out", () => {
    expect(squarify([0, 0], 100, 100)).toEqual([
      { x: 0, y: 0, width: 0, height: 0 },
      { x: 0, y: 0, width: 0, height: 0 },
    ]);
    expect(squarify([1], 0, 100)[0]!.width).toBe(0);
  });
});
