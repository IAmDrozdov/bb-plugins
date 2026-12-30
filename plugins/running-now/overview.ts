// Puts threads, their processes and what is on pause into the rows of the card.
import type { Job, Scan } from "./host-contract";
import { isLeftBusy, isSpinning, type ThreadFacts } from "./pauser";
import type { Overview } from "./schema";
import { isMissed, type Automation } from "./schedules";
import type { PausedRow, PausedSchedule } from "./store";

export interface ThreadNow extends ThreadFacts {
  createdAt: number;
  /** When its status last changed: for a working thread, the start of the turn. For an open question, when it was asked. */
  since: number | null;
  /** It has asked the user something. */
  waits: boolean;
  /** bb counts background commands or agents of it that still run. */
  background: boolean;
}

export interface OverviewInput {
  running: string[];
  /** Threads the sidebar shows waiting, those that ended on a form too: bb itself takes them for finished. */
  waiting: string[];
  scan: Scan | null;
  facts: ReadonlyMap<string, ThreadNow>;
  paused: PausedRow[];
  schedules: Automation[];
  pausedSchedules: PausedSchedule[];
  schedulesProblem: string | null;
  quietSince: number | null;
  busyCpu: number;
  problem: string | null;
  now: number;
}

type Row = Overview["threads"][number];
const byCpu = (a: { cpu: number }, b: { cpu: number }) => b.cpu - a.cpu;

export function buildOverview({ running, waiting, scan, facts: known, paused, schedules, pausedSchedules, schedulesProblem, quietSince, busyCpu, problem, now }: OverviewInput): Overview {
  const held = new Map(paused.map((each) => [each.threadId, each]));
  const facts = new Map(known);
  for (const { threadId: id, title, parentId } of paused) if (!facts.has(id)) facts.set(id, { id, title, parentId, createdAt: 0, since: null, waits: false, background: false });

  // Another bb on this machine marks its processes the same way: threads this one does not know are not its business.
  const jobs = (scan?.jobs ?? []).filter((job) => facts.has(job.threadId));
  const working = new Set(running.filter((id) => facts.has(id)));
  const asks = new Set(waiting);
  // A turn under way has answered the form; a thread on pause is listed as such.
  const isWaiting = (id: string) => !held.has(id) && (facts.get(id)!.waits || (asks.has(id) && !working.has(id)));
  const isBusy = (job: Job) => isLeftBusy(job, busyCpu);
  const isListed = (job: Job) => job.kind === "job" || job.kind === "app";
  const row = (job: Job) => ({ pid: job.pid, startedAt: job.startedAt, name: job.name, count: job.count, cpu: job.cpu, app: job.kind === "app", busy: isBusy(job) });

  const listed = new Set([
    ...working,
    ...held.keys(),
    ...[...facts.keys()].filter(isWaiting),
    ...[...facts.values()].filter((each) => each.background).map((each) => each.id),
    ...jobs.filter((job) => isBusy(job) || isSpinning(job, busyCpu)).map((job) => job.threadId),
  ]);
  const stateOf = (id: string): Row["state"] => {
    const own = held.get(id);
    if (own !== undefined) return own.state;
    return isWaiting(id) ? "waiting" : working.has(id) ? "running" : "background";
  };
  const own = new Map<string, Row>();
  for (const id of listed) {
    const mine = jobs.filter((job) => job.threadId === id);
    const state = stateOf(id);
    own.set(id, {
      id,
      title: facts.get(id)!.title,
      depth: 0,
      state,
      since: held.get(id)?.pausedAt ?? (state === "running" || state === "waiting" ? facts.get(id)!.since : null),
      cpu: mine.reduce((sum, job) => sum + job.cpu, 0),
      jobs: mine.filter(isListed).sort(byCpu).map(row),
      error: held.get(id)?.error ?? null,
    });
  }

  const waits = [...own.values()].filter((each) => each.state === "waiting").sort((a, b) => (b.since ?? 0) - (a.since ?? 0) || (a.id < b.id ? -1 : 1));
  const isStoppable = (id: string) => working.has(id) || facts.get(id)!.background || jobs.some((job) => job.threadId === id && isSpinning(job, busyCpu));

  // The nearest ancestor in the same list: a parent that is quiet, or waits for the user, is left out.
  const isPlaced = (id: string) => listed.has(id) && !isWaiting(id);
  const above = (id: string) => {
    let at = facts.get(id)?.parentId ?? null;
    for (let step = 0; at !== null && !isPlaced(at) && step < 50; step++) at = facts.get(at)?.parentId ?? null;
    return at !== null && isPlaced(at) && at !== id ? at : null;
  };
  // Newest first, whatever a row does: one that moved with its load or its pause would slip away from the mouse.
  const byAge = (a: Row, b: Row) => facts.get(b.id)!.createdAt - facts.get(a.id)!.createdAt || (a.id < b.id ? -1 : 1);
  const threads: Overview["threads"] = [];
  const place = (parent: string | null, depth: number) => {
    const level = [...own.values()].filter((each) => isPlaced(each.id) && above(each.id) === parent).sort(byAge);
    for (const each of level) {
      threads.push({ ...each, depth });
      place(each.id, depth + 1);
    }
  };
  place(null, 0);

  const idle = jobs
    .filter((job) => isListed(job) && !listed.has(job.threadId))
    .sort(byCpu)
    .map((job) => ({ id: job.threadId, title: facts.get(job.threadId)!.title, job: row(job) }));

  return {
    processes: scan?.supported ?? false,
    cores: scan?.cores ?? 1,
    // What the rows add up to.
    cpu: [...waits, ...threads, ...idle.map((each) => each.job)].reduce((sum, each) => sum + each.cpu, 0),
    waiting: waits.map((each) => ({ ...each, stoppable: isStoppable(each.id) })),
    threads,
    idle,
    schedules: [...schedules]
      .sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity))
      .map(({ id, projectId, name, nextRunAt }) => ({ id, projectId, name, nextRunAt })),
    pausedSchedules: pausedSchedules.map((row) => ({ id: row.id, projectId: row.projectId, name: row.name, runAt: row.runAt, missed: isMissed(row, now), error: row.error })),
    schedulesProblem,
    quietSince,
    problem,
  };
}
