// «Система» on the server: samples the machine every few seconds, keeps ten minutes in memory, answers the page.
import { z } from "zod";
import { buildTree, pressureSchema, processName, type Proc, type Sample, type TreeNode } from "./system-model";

export const SAMPLE_MS = 5_000;
export const WINDOW_MS = 10 * 60_000;
const SLOTS = WINDOW_MS / SAMPLE_MS;
/** A footprint read costs about half a second of CPU: often while someone looks, rarely otherwise. */
export const FOOTPRINT_WATCHED_MS = 15_000;
export const FOOTPRINT_IDLE_MS = 60_000;
/** The page reads every few seconds while the card shows; a read this recent counts as watching. */
const WATCH_MS = 20_000;
/** Between two reads of the video card, when a share per process is wanted at once. */
export const GPU_GAP_MS = 1_500;
/** A top row quieter than this the whole window gets no series: the page draws it flat. */
const QUIET_CPU = 1;
const MIB = 1024 * 1024;

export interface SystemNode {
  key: string;
  name: string;
  via: string | null;
  pid: number | null;
  count: number;
  /** Percent of one core. */
  cpu: number;
  /** Bytes. */
  mem: number;
  /** Percent of the GPU's time; null when it was not read at this moment. */
  gpu: number | null;
  /** Per sample, aligned with the view's `samples`; null when the row was quiet. Sent only where asked for. */
  cpuSeries?: number[] | null;
  /** MiB per sample. */
  memSeries?: number[] | null;
  children: SystemNode[];
}
export const systemNodeSchema: z.ZodType<SystemNode> = z.lazy(() =>
  z.object({
    key: z.string(),
    name: z.string(),
    via: z.string().nullable(),
    pid: z.number().nullable(),
    count: z.number(),
    cpu: z.number(),
    mem: z.number(),
    gpu: z.number().nullable(),
    cpuSeries: z.array(z.number()).nullable().optional(),
    memSeries: z.array(z.number()).nullable().optional(),
    children: z.array(systemNodeSchema),
  }),
);

const momentSchema = z.object({
  cores: z.number(),
  /** Cores busy. */
  cpu: z.number(),
  memTotal: z.number(),
  memUsed: z.number(),
  memWired: z.number().nullable(),
  memCompressed: z.number().nullable(),
  memCached: z.number().nullable(),
  swapUsed: z.number().nullable(),
  pressure: pressureSchema.nullable(),
  /** How busy the GPU is, in percent. */
  gpu: z.number().nullable(),
});
type Moment = z.infer<typeof momentSchema>;

export const systemViewSchema = z.object({
  /** Sample times, oldest first; every series is aligned with them. */
  samples: z.array(z.number()),
  /** Cores busy per sample. */
  cpu: z.array(z.number()),
  /** Memory in use per sample, bytes. */
  memUsed: z.array(z.number()),
  /** The moment shown; null before the first sample. */
  at: z.number().nullable(),
  /** When that moment's memory was read as a footprint; null when resident sizes stand in. */
  memAt: z.number().nullable(),
  machine: momentSchema.nullable(),
  nodes: z.array(systemNodeSchema),
  error: z.string().nullable(),
  /** How often memory is read right now. */
  footprintMs: z.number(),
  /** Samples are taken while nobody looks too; otherwise the history starts when the card opens. */
  background: z.boolean(),
});
export type SystemView = z.infer<typeof systemViewSchema>;

export const systemViewInputSchema = z
  .object({
    /** A sample's time to show; null: the newest. */
    at: z.number().nullable(),
    /** Rows the page has unfolded: their children get series too. */
    open: z.array(z.string().max(300)).max(100),
    series: z.boolean(),
  })
  .strict();
export type SystemViewInput = z.infer<typeof systemViewInputSchema>;

export interface SystemDeps {
  sample: (input: { footprint: boolean; gpu: boolean }) => Promise<Sample>;
  /** The setting that keeps sampling while nobody looks. */
  background: () => Promise<boolean>;
  now: () => number;
  wait: (ms: number) => Promise<void>;
  warn: (message: string) => void;
}

/** One sample, kept compact: ten minutes of them stay a few megabytes. */
interface Stored {
  at: number;
  memAt: number | null;
  moment: Moment;
  pid: Int32Array;
  ppid: Int32Array;
  cpu: Float32Array;
  mem: Float64Array;
  /** Null when the GPU was not read, or not twice in a row. */
  gpu: Float32Array | null;
  name: string[];
  via: (string | null)[];
}

/** The newest sample by process, for whoever adds up some of them. */
export interface Snapshot {
  at: number;
  machine: Moment;
  processes: ReadonlyMap<number, { cpu: number; mem: number; gpu: number }>;
  hasGpu: boolean;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

export function createSystem(deps: SystemDeps) {
  const stored: Stored[] = [];
  /** Sequence number of the next sample; slot `seq % SLOTS` of every series belongs to it. */
  let nextSeq = 0;
  /** CPU then MiB per slot, by row key. */
  const series = new Map<string, Float32Array>();
  const lastSeen = new Map<string, number>();
  let latestTree: TreeNode[] = [];
  let previous: { at: number; cpuTime: Map<string, number>; cpuBusy: number; cpuAll: number } | null = null;
  let previousGpu: { at: number; used: Map<number, number> } | null = null;
  let footprint = new Map<number, { comm: string; bytes: number }>();
  let footprintAt: number | null = null;
  /** When a footprint was last asked for: a failing or unsupported read keeps the same cadence. */
  let footprintAskedAt = -Infinity;
  let lastViewAt = -Infinity;
  let gpuAsked = false;
  let background = false;
  let error: string | null = null;
  let running: Promise<void> | null = null;
  // Names repeat in every sample: one copy of each string serves all of them.
  let names = new Map<string, string>();
  const intern = (text: string) => {
    const known = names.get(text);
    if (known !== undefined) return known;
    names.set(text, text);
    return text;
  };

  const watched = () => deps.now() - lastViewAt < WATCH_MS;
  const footprintEvery = () => (watched() ? FOOTPRINT_WATCHED_MS : FOOTPRINT_IDLE_MS);

  /** `took`: the machine's own clock when it began to read. The answer comes later, by a second when `top` is slow. */
  function ingest(sample: Sample, took: number) {
    if (sample.footprint !== null) {
      const comms = new Map(sample.processes.map((process) => [process.pid, process.comm]));
      footprint = new Map();
      for (const [pid, bytes] of sample.footprint) {
        const comm = comms.get(pid);
        if (comm !== undefined) footprint.set(pid, { comm, bytes });
      }
      footprintAt = sample.at;
    }
    // After a pause (nobody watched) a delta would average the whole gap: `ps`'s own recent average is closer.
    const seconds = previous === null || took - previous.at > SAMPLE_MS * 3 ? 0 : (took - previous.at) / 1000;
    const cpuTime = new Map<string, number>();
    let usedFootprint = false;
    const gpuUsed = sample.gpu === null ? null : new Map(sample.gpu.used);
    const gpuSeconds = gpuUsed === null || previousGpu === null || took - previousGpu.at > SAMPLE_MS * 3 ? 0 : (took - previousGpu.at) / 1000;
    const gpuOf = (pid: number) => {
      const now = gpuUsed?.get(pid);
      const before = previousGpu?.used.get(pid);
      return now === undefined || before === undefined || gpuSeconds <= 0 || now < before ? 0 : (now - before) / 1e7 / gpuSeconds;
    };
    const procs: Proc[] = sample.processes.map((process) => {
      const id = `${process.pid}:${process.comm}`;
      cpuTime.set(id, process.cpuTime);
      const before = previous?.cpuTime.get(id);
      // A delta over the last interval is exact; a new process has only `ps`'s own average.
      const cpu = before !== undefined && seconds > 0 && process.cpuTime >= before ? ((process.cpuTime - before) / seconds) * 100 : process.pcpu;
      const known = footprint.get(process.pid);
      const fits = known !== undefined && known.comm === process.comm;
      usedFootprint ||= fits;
      const { name, via } = processName(process.comm, process.script);
      return { pid: process.pid, ppid: process.ppid, name: intern(name), via: via === null ? null : intern(via), cpu, mem: fits ? known.bytes : process.rss, gpu: gpuOf(process.pid) };
    });
    // Work of one process that runs side by side on the video card is counted twice: together they take what is busy.
    const gpuSum = procs.reduce((sum, process) => sum + process.gpu, 0);
    const gpuBusy = sample.gpu?.busy ?? null;
    if (gpuBusy !== null && gpuSum > gpuBusy) for (const process of procs) process.gpu *= gpuBusy / gpuSum;
    const { machine } = sample;
    const busy = previous === null || seconds === 0 ? 0 : machine.cpuBusy - previous.cpuBusy;
    const all = previous === null || seconds === 0 ? 0 : machine.cpuAll - previous.cpuAll;
    const cores = all > 0 ? (busy / all) * machine.cores : procs.reduce((sum, process) => sum + process.cpu, 0) / 100;
    previousGpu = gpuUsed === null ? null : { at: took, used: gpuUsed };
    previous = { at: took, cpuTime, cpuBusy: machine.cpuBusy, cpuAll: machine.cpuAll };

    const seq = nextSeq++;
    stored.push({
      at: sample.at,
      memAt: usedFootprint ? footprintAt : null,
      moment: {
        cores: machine.cores,
        cpu: Math.round(Math.min(machine.cores, Math.max(0, cores)) * 100) / 100,
        memTotal: machine.memTotal,
        memUsed: machine.memUsed,
        memWired: machine.memWired,
        memCompressed: machine.memCompressed,
        memCached: machine.memCached,
        swapUsed: machine.swapUsed,
        pressure: machine.pressure,
        gpu: sample.gpu?.busy ?? null,
      },
      pid: Int32Array.from(procs, (process) => process.pid),
      ppid: Int32Array.from(procs, (process) => process.ppid),
      cpu: Float32Array.from(procs, (process) => process.cpu),
      mem: Float64Array.from(procs, (process) => process.mem),
      gpu: gpuSeconds > 0 ? Float32Array.from(procs, (process) => process.gpu) : null,
      name: procs.map((process) => process.name),
      via: procs.map((process) => process.via),
    });
    latestTree = buildTree(procs);

    const slot = seq % SLOTS;
    const record = (node: TreeNode) => {
      let line = series.get(node.key);
      if (line === undefined) {
        line = new Float32Array(SLOTS * 2);
        series.set(node.key, line);
      }
      line[slot] = node.cpu;
      line[SLOTS + slot] = node.mem / MIB;
      lastSeen.set(node.key, seq);
      for (const child of node.children) record(child);
    };
    for (const node of latestTree) record(node);
    for (const [key, seen] of lastSeen) {
      if (seen === seq) continue;
      if (seq - seen >= SLOTS) {
        series.delete(key);
        lastSeen.delete(key);
        continue;
      }
      const line = series.get(key)!;
      line[slot] = 0;
      line[SLOTS + slot] = 0;
    }
    trim();
    if (seq % SLOTS === SLOTS - 1) {
      names = new Map();
      for (const sample of stored) for (const text of [...sample.name, ...sample.via]) if (text !== null) names.set(text, text);
    }
  }

  function trim() {
    const oldest = deps.now() - WINDOW_MS;
    while (stored.length > SLOTS || (stored.length > 0 && stored[0]!.at < oldest)) stored.shift();
  }

  /** Takes one sample; a call while one runs shares it. */
  function tick(): Promise<void> {
    if (running !== null) return running;
    const footprintDue = deps.now() - footprintAskedAt >= footprintEvery() - SAMPLE_MS / 2;
    if (footprintDue) footprintAskedAt = deps.now();
    gpuAsked = watched();
    running = deps
      .sample({ footprint: footprintDue, gpu: gpuAsked })
      .then(
        (sample) => {
          // Stamped by the server's clock, which trims the window: the host's may run ahead.
          ingest({ ...sample, at: deps.now() }, sample.at);
          error = null;
        },
        (cause: unknown) => {
          const message = cause instanceof Error ? cause.message : String(cause);
          // Once per failure, not once per tick.
          if (message !== error) deps.warn(`system sample failed: ${message}`);
          error = message;
        },
      )
      .finally(() => {
        running = null;
      });
    return running;
  }

  function rebuild(sample: Stored): TreeNode[] {
    return buildTree(
      Array.from(sample.pid, (pid, index) => ({
        pid,
        ppid: sample.ppid[index]!,
        name: sample.name[index]!,
        via: sample.via[index]!,
        cpu: sample.cpu[index]!,
        mem: sample.mem[index]!,
        gpu: sample.gpu?.[index] ?? 0,
      })),
    );
  }

  function line(key: string, firstSeq: number, count: number, at: 0 | 1): number[] | null {
    const values = series.get(key);
    if (values === undefined) return null;
    return Array.from({ length: count }, (_, index) => {
      const value = values[at * SLOTS + ((firstSeq + index) % SLOTS)]!;
      return at === 0 ? round1(value) : Math.round(value);
    });
  }

  /** Counts as a look; answers with a fresh sample rather than an old one. */
  async function newest(): Promise<Stored | undefined> {
    lastViewAt = deps.now();
    const last = stored[stored.length - 1];
    if (last === undefined || deps.now() - last.at > SAMPLE_MS * 2) await tick();
    trim();
    return stored[stored.length - 1];
  }

  return {
    tick,

    /** With `shares` the video card is told per process even on the first look, which takes a second read. */
    async snapshot({ shares = false }: { shares?: boolean } = {}): Promise<Snapshot | null> {
      await newest();
      // The first look after a while finds a sample taken without the video card.
      if (stored.length > 0 && !gpuAsked) await tick();
      if (shares && stored.at(-1)?.moment.gpu != null && stored.at(-1)!.gpu === null) {
        await deps.wait(GPU_GAP_MS);
        await tick();
      }
      const last = stored.at(-1);
      if (last === undefined) return null;
      const processes = new Map(Array.from(last.pid, (pid, index) => [pid, { cpu: last.cpu[index]!, mem: last.mem[index]!, gpu: last.gpu?.[index] ?? 0 }] as const));
      return { at: last.at, machine: last.moment, processes, hasGpu: last.gpu !== null };
    },

    /** Samples every few seconds until `signal` aborts: always with the setting on, else while the card is watched. */
    async run(signal: AbortSignal, wait: (ms: number, signal: AbortSignal) => Promise<void>) {
      while (!signal.aborted) {
        const started = deps.now();
        background = await deps.background().catch(() => false);
        if (background || watched()) await tick();
        await wait(Math.max(250, SAMPLE_MS - (deps.now() - started)), signal).catch(() => undefined);
      }
    },

    async view({ at, open, series: withSeries }: SystemViewInput): Promise<SystemView> {
      const last = await newest();
      const empty = { samples: [], cpu: [], memUsed: [], at: null, memAt: null, machine: null, nodes: [], error, footprintMs: footprintEvery(), background };
      if (last === undefined) return empty;
      const chosen = (at === null ? undefined : stored.find((sample) => sample.at === at)) ?? last;
      const tree = chosen === last ? latestTree : rebuild(chosen);
      const firstSeq = nextSeq - stored.length;
      const opened = new Set(open);
      const convert = (node: TreeNode, withLine: boolean): SystemNode => {
        const out: SystemNode = {
          key: node.key,
          name: node.name,
          via: node.via,
          pid: node.pid,
          count: node.count,
          cpu: round1(node.cpu),
          mem: Math.round(node.mem),
          gpu: chosen.gpu === null ? null : round1(node.gpu),
          children: node.children.map((child) => convert(child, withSeries && opened.has(node.key))),
        };
        if (withLine) {
          const cpu = line(node.key, firstSeq, stored.length, 0);
          const quiet = cpu === null || Math.max(...cpu) < QUIET_CPU;
          out.cpuSeries = quiet ? null : cpu;
          out.memSeries = quiet ? null : line(node.key, firstSeq, stored.length, 1);
        }
        return out;
      };
      return {
        samples: stored.map((sample) => sample.at),
        cpu: stored.map((sample) => sample.moment.cpu),
        memUsed: stored.map((sample) => sample.moment.memUsed),
        at: chosen.at,
        memAt: chosen.memAt,
        machine: chosen.moment,
        nodes: tree.map((node) => convert(node, withSeries)),
        error,
        footprintMs: footprintEvery(),
        background,
      };
    },
  };
}
