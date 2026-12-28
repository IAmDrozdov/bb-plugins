// «Система»: what the machine reports about its processes, and how they fold into a launch tree.
import { z } from "zod";

export const processSchema = z.object({
  pid: z.number().int().min(0),
  ppid: z.number().int().min(0),
  /** CPU seconds used since start, user and system together. */
  cpuTime: z.number().min(0),
  /** The share `ps` reports, a decaying average: used until two samples give a delta. */
  pcpu: z.number().min(0),
  /** Resident bytes: the memory figure when no footprint was read. */
  rss: z.number().min(0),
  /** The executable path, or a name or title the process set itself. */
  comm: z.string().max(1024),
  /** The script an interpreter runs, by base name; null for anything else. */
  script: z.string().max(64).nullable(),
});
export type Process = z.infer<typeof processSchema>;

export const pressureSchema = z.enum(["normal", "warn", "critical"]);
export type Pressure = z.infer<typeof pressureSchema>;

export const machineSchema = z.object({
  cores: z.number().int().min(1),
  /** CPU milliseconds since boot over all cores: busy, and busy plus idle. */
  cpuBusy: z.number().min(0),
  cpuAll: z.number().min(0),
  memTotal: z.number().min(0),
  /** As Activity Monitor counts it: app memory, wired and compressed. */
  memUsed: z.number().min(0),
  memWired: z.number().min(0).nullable(),
  memCompressed: z.number().min(0).nullable(),
  /** File cache the system gives back when it needs room. */
  memCached: z.number().min(0).nullable(),
  swapUsed: z.number().min(0).nullable(),
  pressure: pressureSchema.nullable(),
});
export type Machine = z.infer<typeof machineSchema>;

export const gpuSchema = z.object({
  /** How busy the GPU is, in percent; null when macOS does not say. */
  busy: z.number().min(0).max(100).nullable(),
  /** GPU nanoseconds used since start, by pid. */
  used: z.array(z.tuple([z.number().int(), z.number().min(0)])).max(20_000),
});
export type Gpu = z.infer<typeof gpuSchema>;

export const sampleSchema = z.object({
  at: z.number(),
  processes: z.array(processSchema).max(20_000),
  /** Memory footprint by pid as Activity Monitor shows it; null when not read this time. */
  footprint: z.array(z.tuple([z.number().int(), z.number()])).max(20_000).nullable(),
  /** Null when not read this time, or where the system does not tell it by process. */
  gpu: gpuSchema.nullable(),
  machine: machineSchema,
});
export type Sample = z.infer<typeof sampleSchema>;

/** `[[dd-]hh:]mm:ss[.cc]` as `ps` prints CPU time, in seconds; null when unreadable. */
export function cpuSeconds(text: string): number | null {
  const match = /^(?:(\d+)-)?(\d+(?::\d+){0,2})(?:[.,](\d+))?$/.exec(text.trim());
  if (match === null) return null;
  const whole = match[2]!.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  const fraction = match[3] === undefined ? 0 : Number(`0.${match[3]}`);
  return Number(match[1] ?? 0) * 86_400 + whole + fraction;
}

/** Rows of `ps -A -o pid=,ppid=,time=,%cpu=,rss=,comm=`; `script` is filled in later. */
export function parsePs(text: string): Process[] {
  const rows: Process[] = [];
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d.,]+)\s+(\d+)\s+(.*\S)\s*$/.exec(line);
    if (match === null) continue;
    const cpuTime = cpuSeconds(match[3]!);
    const pcpu = Number(match[4]!.replace(",", "."));
    if (cpuTime === null || !Number.isFinite(pcpu)) continue;
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      cpuTime,
      pcpu,
      rss: Number(match[5]) * 1024,
      comm: match[6]!.slice(0, 1024),
      script: null,
    });
  }
  return rows;
}

/** `ps -o pid=,args=`: the command line by pid. */
export function parseArgs(text: string): Map<number, string> {
  const found = new Map<number, string>();
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (match) found.set(Number(match[1]), match[2]!);
  }
  return found;
}

const UNITS: Record<string, number> = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
/** `top -l 1 -stats pid,mem`: the footprint by pid. */
export function parseTopMemory(text: string): Map<number, number> {
  const found = new Map<number, number>();
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+([\d.]+)([BKMGT])[+-]?\s*$/.exec(line);
    if (match) found.set(Number(match[1]), Math.round(Number(match[2]) * UNITS[match[3]!]!));
  }
  return found;
}

/** `ioreg -r -c AGXDeviceUserClient -l`: each client lists the GPU time of its queues, then the process it belongs to. */
export function parseGpuClients(text: string): Map<number, number> {
  const found = new Map<number, number>();
  let used = 0;
  for (const line of text.split("\n")) {
    if (line.includes('"AppUsage"')) {
      used = 0;
      for (const match of line.matchAll(/"accumulatedGPUTime"=(\d+)/g)) used += Number(match[1]);
      continue;
    }
    const pid = /"IOUserClientCreator" = "pid (\d+),/.exec(line)?.[1];
    if (pid === undefined) continue;
    found.set(Number(pid), (found.get(Number(pid)) ?? 0) + used);
    used = 0;
  }
  return found;
}
/** `ioreg -r -d 1 -c IOAccelerator`. */
export function parseGpuBusy(text: string): number | null {
  const busy = /"Device Utilization %"=(\d+)/.exec(text)?.[1];
  return busy === undefined ? null : Math.min(100, Number(busy));
}

const PAGE = /page size of (\d+) bytes/;
/** `vm_stat` in bytes: used as Activity Monitor counts it, and its parts. */
export function parseVmStat(text: string): { used: number; wired: number; compressed: number; cached: number } | null {
  const page = Number(PAGE.exec(text)?.[1] ?? NaN);
  if (!Number.isFinite(page)) return null;
  const pages = (label: string) => Number(new RegExp(`^${label}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? 0) * page;
  const anonymous = pages("Anonymous pages");
  const purgeable = pages("Pages purgeable");
  const wired = pages("Pages wired down");
  const compressed = pages("Pages occupied by compressor");
  return {
    used: Math.max(0, anonymous - purgeable) + wired + compressed,
    wired,
    compressed,
    cached: pages("File-backed pages") + purgeable,
  };
}

/** `sysctl -n vm.swapusage kern.memorystatus_vm_pressure_level`. */
export function parseSysctl(text: string): { swapUsed: number | null; pressure: Pressure | null } {
  const swap = /used = ([\d.]+)([BKMGT])/.exec(text);
  const level = /^\s*(\d+)\s*$/m.exec(text.replace(/^.*total = .*$/m, ""))?.[1];
  return {
    swapUsed: swap ? Math.round(Number(swap[1]) * UNITS[swap[2]!]!) : null,
    pressure: level === "1" ? "normal" : level === "2" ? "warn" : level === "4" ? "critical" : null,
  };
}

/** `/proc/meminfo` on Linux, in bytes. */
export function parseMeminfo(text: string): { total: number; used: number; cached: number; swapUsed: number } | null {
  const kb = (label: string) => Number(new RegExp(`^${label}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? NaN) * 1024;
  const total = kb("MemTotal");
  const available = kb("MemAvailable");
  if (!Number.isFinite(total) || !Number.isFinite(available)) return null;
  const or0 = (value: number) => (Number.isFinite(value) ? value : 0);
  return {
    total,
    used: Math.max(0, total - available),
    cached: or0(kb("Cached")) + or0(kb("Buffers")),
    swapUsed: Math.max(0, or0(kb("SwapTotal")) - or0(kb("SwapFree"))),
  };
}

/** Programs whose own name says little: the script they run names the row instead. */
export const INTERPRETER = /^(?:node|nodejs|bun|deno|python[\d.]*|Python|pythonw|ruby|perl|php|java)$/;
const GENERIC = /^(?:index|main|cli|server|app|run|start|__main__|entry|program)$/i;
const CONTAINER = /^(?:dist|build|lib|bin|\.bin|out|src|esm|cjs|scripts?)$/i;
const SAFE_NAME = /^[\w.@+-]{1,64}$/;
/** Interpreter flags whose value is the next word, not the script. */
const TAKES_VALUE = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "--env-file", "-C", "--conditions", "--title", "-W", "-X", "-cp", "-classpath", "--class-path"]);

const stripExtension = (name: string) => name.replace(/\.(?:[cm]?[jt]s|py|rb|pl|php|jar)$/i, "");

/** The script an interpreter's command line runs, by base name: no folders, no flags. */
export function scriptName(args: string): string | null {
  const words = args.trim().split(/\s+/).slice(1);
  for (let index = 0; index < words.length; index++) {
    const word = words[index]!;
    if (word === "-m") return clean(words[index + 1] ?? "");
    if (word === "-c" || word === "-e" || word === "--eval" || word === "-") return null;
    if (TAKES_VALUE.has(word)) index += 1;
    if (word.startsWith("-")) continue;
    // `--max-old-space-size 4096`: a bare number after a flag is the flag's value.
    if (/^\d+$/.test(word) && words[index - 1]?.startsWith("-")) continue;
    const parts = word.split("/").filter((part) => part !== "" && part !== "." && part !== "..");
    let at = parts.length - 1;
    let name = stripExtension(parts[at] ?? "");
    // `…/package/dist/index.js` says more by its package than by `index`.
    while (GENERIC.test(name) && at > 0) {
      at -= 1;
      while (at > 0 && CONTAINER.test(parts[at]!)) at -= 1;
      if (CONTAINER.test(parts[at]!)) break;
      name = parts[at]!;
    }
    return clean(name);
  }
  return null;
}
const clean = (name: string) => (SAFE_NAME.test(name) && /[A-Za-z]/.test(name) ? name : null);

/** `@scope/tool@1.2.3` → `tool`. */
function packageName(spec: string): string {
  const match = /^(?:@[^/]+\/)?([^@\s]+)/.exec(spec);
  return match?.[1] ?? spec;
}

export interface Named {
  name: string;
  /** The interpreter when the row is named by its script. */
  via: string | null;
}

const APP = /\/([^/]+)\.app\//;
/** Row keys carry names, and the page sends keys back: a name is kept short. */
const NAME_MAX = 80;
/** A process's row name: its app, its script, its executable, or the title it set, without flags. */
export function processName(comm: string, script: string | null): Named {
  const path = comm.startsWith("/");
  const base = path ? comm.slice(comm.lastIndexOf("/") + 1) : comm.replace(/^-/, "");
  if (script !== null && INTERPRETER.test(base)) return { name: script, via: base };
  // The outermost bundle: an app's helpers inside it count toward the app.
  const app = path ? APP.exec(comm) : null;
  if (app?.[1]) return { name: app[1].slice(0, NAME_MAX), via: null };
  if (path) return { name: (base || comm).slice(0, NAME_MAX), via: null };
  const runner = /^(?:npm exec|npx|pnpm dlx|bunx|uvx)\s+(\S+)/.exec(base);
  if (runner?.[1]) return { name: packageName(runner[1]).slice(0, NAME_MAX), via: null };
  // A title the process set can carry its arguments: keep what comes before the first flag.
  const title = base.split(/\s+-/)[0]!.trim().replace(/:$/, "").slice(0, 60);
  return { name: title || "?", via: null };
}

/** Launchers whose children count toward whoever started the launcher. */
const TRANSPARENT = new Set(["sh", "bash", "zsh", "dash", "fish", "login", "env", "nohup", "caffeinate", "timeout", "uv", "sudo"]);

export interface Proc {
  pid: number;
  ppid: number;
  name: string;
  via: string | null;
  /** Percent of one core. */
  cpu: number;
  /** Bytes. */
  mem: number;
  /** Percent of the GPU's time. */
  gpu: number;
}

export interface TreeNode {
  /** Stable while the process lives: `g:` an app at the top, `p:` a process, `>` a set of equal leaves. */
  key: string;
  name: string;
  via: string | null;
  /** Null when the row stands for several processes. */
  pid: number | null;
  /** Processes in the row, its children's included. */
  count: number;
  cpu: number;
  mem: number;
  gpu: number;
  children: TreeNode[];
}

/**
 * Folds processes into rows by who started whom. A child named like its parent's row joins it
 * (an app's helpers, a chain of one program), and so do shells and other launchers; top-level rows
 * with one name merge, and so do childless siblings with one name.
 */
export function buildTree(processes: Proc[]): TreeNode[] {
  const byPid = new Map(processes.map((process) => [process.pid, process]));
  const heads = new Map<number, Proc>();
  const headOf = (process: Proc, seen = new Set<number>()): Proc => {
    const known = heads.get(process.pid);
    if (known !== undefined) return known;
    let head = process;
    const parent = byPid.get(process.ppid);
    // Pid 0 and 1 (the kernel, launchd or init) start everything: their children are the top rows.
    if (process.pid > 1 && parent !== undefined && parent.pid > 1 && !seen.has(parent.pid)) {
      seen.add(process.pid);
      const up = headOf(parent, seen);
      if ((process.via === null && TRANSPARENT.has(process.name)) || (process.name === up.name && process.via === up.via)) head = up;
    }
    heads.set(process.pid, head);
    return head;
  };

  const nodes = new Map<number, TreeNode>();
  const parentOf = new Map<number, number | null>();
  for (const process of processes) {
    const head = headOf(process);
    let node = nodes.get(head.pid);
    if (node === undefined) {
      node = { key: `p:${head.pid}:${head.name}`, name: head.name, via: head.via, pid: head.pid, count: 0, cpu: 0, mem: 0, gpu: 0, children: [] };
      nodes.set(head.pid, node);
      const parent = byPid.get(head.ppid);
      parentOf.set(head.pid, head.pid > 1 && parent !== undefined && parent.pid > 1 ? headOf(parent).pid : null);
    }
    node.count += 1;
    node.cpu += process.cpu;
    node.mem += process.mem;
    node.gpu += process.gpu;
  }

  // Parents that loop back (never seen from `ps`, but cheap to rule out) would hide the whole loop.
  for (const pid of nodes.keys()) {
    const path = new Set([pid]);
    for (let at = parentOf.get(pid) ?? null; at !== null; at = parentOf.get(at) ?? null) {
      if (path.has(at)) {
        parentOf.set(pid, null);
        break;
      }
      path.add(at);
    }
  }

  const roots: TreeNode[] = [];
  for (const [pid, node] of nodes) {
    const parent = parentOf.get(pid);
    const into = parent == null ? undefined : nodes.get(parent);
    if (into === undefined || into === node) roots.push(node);
    else into.children.push(node);
  }

  const total = (node: TreeNode): TreeNode => {
    node.children = mergeLeaves(node.key, node.children.map(total));
    for (const child of node.children) {
      node.count += child.count;
      node.cpu += child.cpu;
      node.mem += child.mem;
      node.gpu += child.gpu;
    }
    return node;
  };

  const byName = new Map<string, TreeNode[]>();
  for (const root of roots.map(total)) byName.set(root.name, [...(byName.get(root.name) ?? []), root]);
  // A top row is keyed by its name, so its history survives a restart of the app.
  return [...byName].map(([name, group]) => ({
    key: `g:${name}`,
    name,
    via: group[0]!.via,
    pid: group.length === 1 ? group[0]!.pid : null,
    count: group.reduce((sum, root) => sum + root.count, 0),
    cpu: group.reduce((sum, root) => sum + root.cpu, 0),
    mem: group.reduce((sum, root) => sum + root.mem, 0),
    gpu: group.reduce((sum, root) => sum + root.gpu, 0),
    children: mergeLeaves(`g:${name}`, group.flatMap((root) => root.children)),
  }));
}

/** Childless siblings with one name and interpreter become one row, keyed by its parent, name and interpreter. */
function mergeLeaves(parentKey: string, children: TreeNode[]): TreeNode[] {
  const kept: TreeNode[] = [];
  const leaves = new Map<string, TreeNode>();
  for (const child of children) {
    if (child.children.length > 0) {
      kept.push(child);
      continue;
    }
    const id = `${child.name}\0${child.via ?? ""}`;
    const same = leaves.get(id);
    if (same === undefined) {
      const leaf = { ...child, key: `${parentKey}>${child.name}${child.via === null ? "" : ` (${child.via})`}` };
      leaves.set(id, leaf);
      kept.push(leaf);
    } else {
      same.pid = null;
      same.count += child.count;
      same.cpu += child.cpu;
      same.mem += child.mem;
      same.gpu += child.gpu;
    }
  }
  return kept;
}
