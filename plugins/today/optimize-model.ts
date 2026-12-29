// «Оптимизировать»: what the running-now plugin offers to let go, with what each thing takes now, and what a choice would free.
import { z } from "zod";
import { pressureSchema } from "./system-model";
import type { Snapshot } from "./system";

export const modeSchema = z.enum(["keep", "soft", "stop"]);
export type Mode = z.infer<typeof modeSchema>;
export const presetSchema = z.enum(["work", "game"]);
export type Preset = z.infer<typeof presetSchema>;

const offeredSchema = z.object({
  id: z.string(),
  kind: z.enum(["window", "thread", "stand", "app"]),
  title: z.string(),
  depth: z.number(),
  working: z.boolean(),
  stands: z.array(z.object({ name: z.string(), containers: z.number() })),
  owner: z.string().nullable(),
  can: z.array(modeSchema),
  presets: z.object({ work: modeSchema, game: modeSchema }),
  pids: z.array(z.number()),
  /** Of its containers: percent of one core, and bytes. */
  cpu: z.number(),
  mem: z.number(),
});
const rowSchema = z.object({ id: z.string(), kind: offeredSchema.shape.kind, mode: modeSchema, title: z.string(), at: z.number(), error: z.string().nullable(), /** Its messages wait; without it a stopped thread wakes by itself. */ held: z.boolean(), pids: z.array(z.number()) });
/** Cores, bytes and percent of the GPU that everything but the game takes. */
export const loadSchema = z.object({ cpu: z.number(), mem: z.number(), gpu: z.number().nullable() });
export type Load = z.infer<typeof loadSchema>;

/** What the running-now plugin answers to `relief`, as far as it is used here. */
export const reliefSchema = z.object({
  supported: z.boolean(),
  game: z.object({ key: z.string(), name: z.string(), pids: z.array(z.number()) }).nullable(),
  on: z.object({ since: z.number(), game: z.string().nullable(), before: loadSchema.nullable(), rows: z.array(rowSchema) }).nullable(),
  busy: z.enum(["apply", "undo"]).nullable(),
  problems: z.array(z.string()),
  items: z.array(offeredSchema),
});
export type Relief = z.infer<typeof reliefSchema>;

const itemSchema = offeredSchema.omit({ pids: true }).extend({ gpu: z.number() });
export type OptimizeItem = z.infer<typeof itemSchema>;
export const optimizeViewSchema = z.object({
  /** False without the running-now plugin, or where it cannot tell processes apart: the page shows no button. */
  available: z.boolean(),
  game: z.string().nullable(),
  /** What is close to its limit. */
  limit: z.enum(["gpu", "mem", "cpu"]).nullable(),
  machine: z.object({ cores: z.number(), cpu: z.number(), gpu: z.number().nullable(), memUsed: z.number(), memTotal: z.number(), pressure: pressureSchema.nullable() }).nullable(),
  /** Everything but the game; slowed work is not in `cpu`, it runs on other cores. */
  load: loadSchema.nullable(),
  on: z.object({ since: z.number(), before: loadSchema.nullable(), rows: z.array(rowSchema.omit({ pids: true, at: true })) }).nullable(),
  busy: reliefSchema.shape.busy,
  problems: z.array(z.string()),
  items: z.array(itemSchema),
});
export type OptimizeView = z.infer<typeof optimizeViewSchema>;
export const NOT_AVAILABLE: OptimizeView = { available: false, game: null, limit: null, machine: null, load: null, on: null, busy: null, problems: [], items: [] };

/** From here a resource holds the game back. */
const GPU_FULL = 85;
const CPU_FULL = 0.8;
export function limitOf(machine: Snapshot["machine"]): OptimizeView["limit"] {
  if (machine.pressure === "critical") return "mem";
  if (machine.gpu !== null && machine.gpu >= GPU_FULL) return "gpu";
  if (machine.pressure === "warn") return "mem";
  return machine.cpu >= machine.cores * CPU_FULL ? "cpu" : null;
}

/** Puts the numbers of the last sample to what the running-now plugin listed; a process counts once. */
export function buildOptimize(relief: Relief, now: Snapshot | null): OptimizeView {
  const counted = new Set<number>();
  const sum = (pids: number[]) => {
    const total = { cpu: 0, mem: 0, gpu: 0 };
    for (const pid of pids) {
      const process = now?.processes.get(pid);
      if (process === undefined || counted.has(pid)) continue;
      counted.add(pid);
      total.cpu += process.cpu;
      total.mem += process.mem;
      total.gpu += process.gpu;
    }
    return total;
  };
  const game = sum(relief.game?.pids ?? []);
  const slowed = sum((relief.on?.rows ?? []).filter((row) => row.kind === "thread" && row.mode === "soft").flatMap((row) => row.pids));
  const items = relief.items.map(({ pids, ...item }) => {
    const own = sum(pids);
    return { ...item, cpu: item.cpu + own.cpu, mem: item.mem + own.mem, gpu: own.gpu };
  });
  let load: Load | null = null;
  if (now !== null) {
    // Added up from the processes, like the items: the machine's own number is read a moment apart from theirs.
    let gpu = -game.gpu;
    let cpu = -game.cpu - slowed.cpu;
    for (const process of now.processes.values()) {
      gpu += process.gpu;
      cpu += process.cpu;
    }
    load = {
      cpu: Math.max(0, cpu / 100),
      mem: Math.max(0, now.machine.memUsed - game.mem),
      gpu: now.hasGpu ? Math.max(0, gpu) : null,
    };
  }
  return {
    available: relief.supported,
    game: relief.game?.name ?? null,
    limit: now === null ? null : limitOf(now.machine),
    machine: now === null ? null : { cores: now.machine.cores, cpu: now.machine.cpu, gpu: now.machine.gpu, memUsed: now.machine.memUsed, memTotal: now.machine.memTotal, pressure: now.machine.pressure },
    load,
    on: relief.on === null ? null : { since: relief.on.since, before: relief.on.before, rows: relief.on.rows.map(({ pids: _, at: __, ...row }) => row) },
    busy: relief.busy,
    problems: relief.problems,
    items,
  };
}

export const presetModes = (items: Pick<OptimizeItem, "id" | "presets" | "working">[], preset: Preset) => items.map((item) => ({ id: item.id, mode: item.presets[preset], working: item.working }));

/** What the choice frees, at most as much as there is. */
export function freed(items: OptimizeItem[], modeOf: (item: OptimizeItem) => Mode, load: Load): Load {
  const total = { cpu: 0, mem: 0, gpu: 0 };
  for (const item of items) {
    const mode = modeOf(item);
    if (mode === "keep") continue;
    // Still pictures spare the GPU; slowed work leaves the fast cores. Memory comes back only from what ends.
    if (item.kind !== "window") total.cpu += item.cpu / 100;
    if (item.kind === "window" || mode === "stop") total.gpu += item.gpu;
    if (mode === "stop") total.mem += item.mem;
  }
  return { cpu: Math.min(total.cpu, load.cpu), mem: Math.min(total.mem, load.mem), gpu: load.gpu === null ? null : Math.min(total.gpu, load.gpu) };
}

const ORDER: Record<NonNullable<OptimizeView["limit"]> | "none", OptimizeItem["kind"][]> = {
  gpu: ["window", "app", "thread", "stand"],
  mem: ["app", "stand", "thread", "window"],
  cpu: ["thread", "stand", "app", "window"],
  none: ["thread", "stand", "app", "window"],
};
/** Groups by what frees the resource at its limit; inside a group the largest first, threads in the order of their tree. */
export function groupItems(items: OptimizeItem[], limit: OptimizeView["limit"]): { kind: OptimizeItem["kind"]; items: OptimizeItem[] }[] {
  const by = limit === "gpu" ? (item: OptimizeItem) => item.gpu : limit === "cpu" ? (item: OptimizeItem) => item.cpu : (item: OptimizeItem) => item.mem;
  return ORDER[limit ?? "none"]
    .map((kind) => {
      const own = items.filter((item) => item.kind === kind);
      return { kind, items: kind === "thread" ? own : own.sort((a, b) => by(b) - by(a) || b.mem - a.mem) };
    })
    .filter((group) => group.items.length > 0);
}
