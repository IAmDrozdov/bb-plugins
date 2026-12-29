// Which processes belong to which thread. bb gives every agent BB_THREAD_ID and children inherit it, so a process
// tells its thread even after whoever started it is gone.
import type { Job } from "./host-contract";

export interface Row {
  pid: number;
  ppid: number;
  startedAt: string;
  /** CPU seconds since start. */
  cpuTime: number;
  /** The recent share `ps` reports. */
  pcpu: number;
  comm: string;
}
export interface Member extends Row {
  cpu: number;
}
export interface FoundJob extends Job {
  members: Member[];
}
export interface Previous {
  at: number;
  cpuTime: ReadonlyMap<string, number>;
}

export const identity = (row: { pid: number; startedAt: string }) => `${row.pid}@${row.startedAt}`;

function cpuSeconds(text: string): number | null {
  const match = /^(?:(\d+)-)?(\d+(?::\d+){0,2}(?:\.\d+)?)$/.exec(text);
  if (match === null) return null;
  return Number(match[1] ?? 0) * 86_400 + match[2]!.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

const ROW = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(\S+)\s+([\d.]+)\s+(\S.*)$/;
/** Rows of `ps -o pid=,ppid=,lstart=,time=,%cpu=,comm=` in the C locale. */
export function parseRows(text: string): Row[] {
  const rows: Row[] = [];
  for (const line of text.split("\n")) {
    const match = ROW.exec(line);
    const cpuTime = match === null ? null : cpuSeconds(match[4]!);
    if (match === null || cpuTime === null) continue;
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      startedAt: match[3]!.replace(/\s+/g, " "),
      cpuTime,
      pcpu: Number(match[5]),
      comm: match[6]!.trimEnd(),
    });
  }
  return rows;
}

/** Reads `ps -E -o pid=,command=`, which holds whole environments: only the thread id is taken out of it. */
export function parseOwners(text: string): Map<number, string> {
  const owners = new Map<number, string>();
  for (const line of text.split("\n")) {
    const at = line.lastIndexOf(" BB_THREAD_ID=");
    if (at < 0) continue;
    const id = /^thr_[a-z0-9]{4,40}(?=\s|$)/.exec(line.slice(at + 14, at + 80))?.[0];
    const pid = Number.parseInt(line, 10);
    if (id !== undefined && pid > 0) owners.set(pid, id);
  }
  return owners;
}

/** `ps -o pid=,args=`: the command line by pid. */
export function parseArgs(text: string): Map<number, string> {
  const found = new Map<number, string>();
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (match !== null) found.set(Number(match[1]), match[2]!);
  }
  return found;
}

const SHELL = /^-?(?:sh|bash|zsh|dash|fish|env|nohup|timeout|caffeinate)$/;
export const INTERPRETER = /^(?:python[\d.]*|node|bun|deno|ruby|perl|php)$/i;
const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** `open` hands its environment on, so an app the agent opened carries the thread id too. Python on macOS is an app bundle as well. */
const isApp = (row: Row) => row.ppid === 1 && /\.app\/Contents\//.test(row.comm) && !INTERPRETER.test(base(row.comm));

/** A program's name for the list: an interpreter shows the script it runs. Arguments can hold secrets and never leave. */
export function programName(comm: string, args: string | undefined): string {
  const program = base(comm).slice(0, 64) || "?";
  if (!INTERPRETER.test(program) || args === undefined) return program;
  // The path of the interpreter may hold spaces, so its own length is cut off when it is there.
  const words = (args.startsWith(comm) ? args.slice(comm.length) : args.replace(/^\S+/, "")).trim().split(/\s+/);
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!;
    if (word === "-m") return /^[\w.]{1,64}$/.exec(words[at + 1] ?? "")?.[0] ?? program;
    if (/^-(?:c|e|p|-eval|-print)$/.test(word)) return program;
    if (word.startsWith("-")) continue;
    return /^[\w.@+-]{1,64}$/.exec(base(word))?.[0] ?? program;
  }
  return program;
}

export interface FindInput {
  rows: Row[];
  owners: ReadonlyMap<number, string>;
  /** The program bb runs as and one of its processes: bb is never part of a job. */
  bb: { path: string; pid: number };
  now: number;
  previous: Previous | null;
}

/** The jobs of every thread: a process started by the agent, or left behind by one, with everything below it. */
export function findJobs({ rows, owners, bb, now, previous }: FindInput): Omit<FoundJob, "name">[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const own = new Set<number>();
  for (let at = byPid.get(bb.pid); at !== undefined && !own.has(at.pid); at = byPid.get(at.ppid)) own.add(at.pid);
  // Installed from npm, bb runs as plain `node`: there only a process without a thread id can be bb's.
  const shared = INTERPRETER.test(base(bb.path));
  const isBb = (row: Row | undefined) => row !== undefined && (own.has(row.pid) || (row.comm === bb.path && !(shared && owners.has(row.pid))));

  // macOS hides the environment of its own programs. An orphaned shell among them goes with the child that tells its
  // thread: ending the child alone lets the shell go on to its next command.
  const orphanShells = new Map<number, string>();
  for (const [pid, owner] of owners) {
    const parent = byPid.get(byPid.get(pid)?.ppid ?? 0);
    if (parent !== undefined && parent.ppid === 1 && !owners.has(parent.pid) && SHELL.test(base(parent.comm))) orphanShells.set(parent.pid, owner);
  }

  const known = new Map<number, string | null>();
  function ownerOf(pid: number): string | null {
    const cached = known.get(pid);
    if (cached !== undefined) return cached;
    known.set(pid, null);
    const row = byPid.get(pid);
    const owner = row === undefined || isBb(row) ? null : (owners.get(pid) ?? orphanShells.get(pid) ?? ownerOf(row.ppid));
    known.set(pid, owner);
    return owner;
  }
  // What bb starts itself is the agent, or a terminal when it is a shell. An agent runs commands through a shell, so
  // its other children are its own parts: a wrapped binary, MCP servers. All of a terminal is the user's.
  const kinds = new Map<number, "agent" | "terminal" | "job">();
  function kindOf(row: Row): "agent" | "terminal" | "job" {
    const cached = kinds.get(row.pid);
    if (cached !== undefined) return cached;
    kinds.set(row.pid, "job");
    const parent = byPid.get(row.ppid);
    const shell = SHELL.test(base(row.comm));
    let kind: "agent" | "terminal" | "job" = "job";
    if (parent !== undefined && isBb(parent)) kind = shell ? "terminal" : "agent";
    else if (parent !== undefined && ownerOf(parent.pid) !== null) {
      const above = kindOf(parent);
      kind = above === "terminal" || (above === "agent" && !shell) ? above : "job";
    }
    kinds.set(row.pid, kind);
    return kind;
  }
  function rootOf(row: Row): Row {
    let at = row;
    for (let step = 0; step < rows.length; step++) {
      const parent = byPid.get(at.ppid);
      if (parent === undefined || ownerOf(parent.pid) !== ownerOf(row.pid) || kindOf(parent) !== kindOf(row)) break;
      at = parent;
    }
    return at;
  }

  const seconds = previous === null ? 0 : (now - previous.at) / 1000;
  const cpuOf = (row: Row) => (previous === null || seconds <= 0 ? row.pcpu : (Math.max(0, row.cpuTime - (previous.cpuTime.get(identity(row)) ?? 0)) / seconds) * 100);

  const jobs = new Map<number, Omit<FoundJob, "name">>();
  for (const row of rows) {
    const threadId = ownerOf(row.pid);
    if (threadId === null) continue;
    const root = rootOf(row);
    let job = jobs.get(root.pid);
    if (job === undefined) {
      job = { threadId, pid: root.pid, startedAt: root.startedAt, count: 0, cpu: 0, pids: [], kind: isApp(root) ? "app" : kindOf(root), members: [] };
      jobs.set(root.pid, job);
    }
    const cpu = cpuOf(row);
    job.members.push({ ...row, cpu });
    job.pids.push(row.pid);
    job.count += 1;
    job.cpu += cpu;
  }
  return [...jobs.values()];
}

/** The member a job is called after: its busiest program, a shell only when there is nothing else. */
export function leadOf(job: { pid: number; members: Member[] }): Member {
  const programs = job.members.filter((member) => !SHELL.test(base(member.comm)));
  return (programs.length > 0 ? programs : job.members).reduce((best, member) => (member.cpu > best.cpu ? member : best));
}

/** Parents before children, so that a shell does not start its next command when the current one ends. */
export function endOrder(job: { pid: number; members: Member[] }): Member[] {
  const byPid = new Map(job.members.map((member) => [member.pid, member]));
  const depth = (member: Member) => {
    let steps = 0;
    for (let at: Member | undefined = member; at !== undefined && at.pid !== job.pid && steps < job.members.length; at = byPid.get(at.ppid)) steps += 1;
    return steps;
  };
  return [...job.members].sort((a, b) => depth(a) - depth(b));
}
