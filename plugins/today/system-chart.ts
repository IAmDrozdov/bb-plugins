// «Система» on the page: sparkline geometry, the time axis and search over the launch tree.
import type { SystemNode } from "./server";

/** Also in system.ts: how often the machine is sampled and how much of it is kept. */
export const SAMPLE_MS = 5_000;
export const WINDOW_MS = 10 * 60_000;
/** The sparkline's drawing box; the SVG stretches it to the cell. */
export const SPARK_WIDTH = 1000;
const BASE = 92;
const RANGE = 80;

/** Where on the axis a sample sits, 0 (ten minutes ago) to 1 (the newest sample). */
export const position = (at: number, end: number) => Math.min(1, Math.max(0, 1 - (end - at) / WINDOW_MS));

/** The chart's top, in percent of one core: one, two, four… cores, so rows stay comparable. */
export function ceilingFor(values: number[]): number {
  const max = Math.max(100, ...values.filter(Number.isFinite));
  return 100 * 2 ** Math.ceil(Math.log2(max / 100) - 1e-9);
}

export const sparkY = (value: number, ceiling: number) => BASE - Math.min(1, Math.max(0, value) / ceiling) * RANGE;

/**
 * A row's CPU line and the area under it. A gap in sampling (nobody watched) breaks the line;
 * a quiet row (no series) is drawn flat along the samples there are.
 */
export function sparkPath(samples: number[], series: number[] | null, ceiling: number): { line: string; area: string } {
  const end = samples[samples.length - 1];
  if (end === undefined) return { line: "", area: "" };
  let line = "";
  let area = "";
  let run: [number, number][] = [];
  const flush = () => {
    if (run.length === 0) return;
    const [first] = run;
    let piece = `M${first![0].toFixed(1)},${first![1].toFixed(1)}`;
    for (let index = 1; index < run.length; index++) {
      const [x, y] = run[index]!;
      const [px, py] = run[index - 1]!;
      const mid = ((px + x) / 2).toFixed(1);
      piece += ` C${mid},${py.toFixed(1)} ${mid},${y.toFixed(1)} ${x.toFixed(1)},${y.toFixed(1)}`;
    }
    line += piece;
    const last = run[run.length - 1]!;
    area += `${piece} L${last[0].toFixed(1)},${BASE} L${first![0].toFixed(1)},${BASE} Z`;
    run = [];
  };
  samples.forEach((at, index) => {
    const previous = samples[index - 1];
    if (previous !== undefined && at - previous > SAMPLE_MS * 2.5) flush();
    run.push([position(at, end) * SPARK_WIDTH, sparkY(series?.[index] ?? 0, ceiling)]);
  });
  flush();
  return { line, area };
}

/** The sample nearest to a point on the axis (0…1). */
export function nearestSample(samples: number[], fraction: number): number | null {
  const end = samples[samples.length - 1];
  if (end === undefined) return null;
  const at = end - (1 - Math.min(1, Math.max(0, fraction))) * WINDOW_MS;
  let best = 0;
  for (let index = 1; index < samples.length; index++)
    if (Math.abs(samples[index]! - at) < Math.abs(samples[best]! - at)) best = index;
  return best;
}

export interface Found {
  /** Rows to show: the matches and everything above them. */
  shown: Set<string>;
  /** Rows unfolded so a match inside them shows. */
  expanded: Set<string>;
  hits: Set<string>;
  query: string;
}

/** Rows whose name or pid contains `query`, with their ancestors; null for an empty query. */
export function findInTree(nodes: SystemNode[], query: string): Found | null {
  const needle = query.trim().toLowerCase();
  if (needle === "") return null;
  const found: Found = { shown: new Set(), expanded: new Set(), hits: new Set(), query: needle };
  const visit = (node: SystemNode): boolean => {
    const hit = node.name.toLowerCase().includes(needle) || (node.pid !== null && String(node.pid).includes(needle));
    let inside = false;
    for (const child of node.children) inside = visit(child) || inside;
    if (hit) found.hits.add(node.key);
    if (inside) found.expanded.add(node.key);
    if (hit || inside) found.shown.add(node.key);
    return hit || inside;
  };
  for (const node of nodes) visit(node);
  return found;
}

/** «из 14 ядер», «из 1 ядра». */
export function ofCores(count: number): string {
  return count % 10 === 1 && count % 100 !== 11 ? `из ${count} ядра` : `из ${count} ядер`;
}
