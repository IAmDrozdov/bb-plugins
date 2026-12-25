// Puts threads, their processes and what is on pause into the rows of the card.
import type { Job, Scan } from "./host-contract";
import { ENDING_MS, isLeftBusy, isSpinning, type ThreadFacts } from "./pauser";
import type { Overview } from "./schema";
import { isMissed, type Automation } from "./schedules";
import type { PausedRow, PausedSchedule } from "./store";

export interface OverviewInput {
  running: string[];
  scan: Scan | null;
  facts: ReadonlyMap<string, ThreadFacts>;
  paused: PausedRow[];
  schedules: Automation[];
  pausedSchedules: PausedSchedule[];
  schedulesProblem: string | null;
  quietSince: number | null;
  busyCpu: number;
  problem: string | null;
  now: number;
}

const byCpu = (a: { cpu: number }, b: { cpu: number }) => b.cpu - a.cpu;

export function buildOverview({ running, scan, facts, paused, schedules, pausedSchedules, schedulesProblem, quietSince, busyCpu, problem, now }: OverviewInput): Overview {
  // Another bb on this machine marks its processes the same way: threads this one does not know are not its business.
  const jobs = (scan?.jobs ?? []).filter((job) => facts.has(job.threadId));
  const working = new Set(running.filter((id) => facts.has(id)));
  const isBusy = (job: Job) => isLeftBusy(job, busyCpu);
  const isListed = (job: Job) => job.kind === "job" || job.kind === "app";
  const row = (job: Job) => ({ pid: job.pid, startedAt: job.startedAt, name: job.name, count: job.count, cpu: job.cpu, app: job.kind === "app", busy: isBusy(job) });

  // Just paused: its processes are being ended, so it does not come back as a thread that works.
  const ending = new Set(paused.filter((each) => now - each.pausedAt < ENDING_MS).map((each) => each.threadId));
  const listed = new Set([...working, ...jobs.filter((job) => (isBusy(job) || isSpinning(job, busyCpu)) && !ending.has(job.threadId)).map((job) => job.threadId)]);
  const own = new Map<string, Overview["threads"][number]>();
  for (const id of listed) {
    const mine = jobs.filter((job) => job.threadId === id);
    own.set(id, {
      id,
      title: facts.get(id)!.title,
      depth: 0,
      running: working.has(id),
      cpu: mine.reduce((sum, job) => sum + job.cpu, 0),
      jobs: mine.filter(isListed).sort(byCpu).map(row),
    });
  }

  // The nearest listed ancestor: a parent that is quiet itself is left out.
  const above = (id: string) => {
    let at = facts.get(id)?.parentId ?? null;
    for (let step = 0; at !== null && !listed.has(at) && step < 50; step++) at = facts.get(at)?.parentId ?? null;
    return at !== null && listed.has(at) && at !== id ? at : null;
  };
  const threads: Overview["threads"] = [];
  const place = (parent: string | null, depth: number) => {
    const level = [...own.values()].filter((each) => above(each.id) === parent).sort(byCpu);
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
    cpu: [...threads, ...idle.map((each) => each.job)].reduce((sum, each) => sum + each.cpu, 0),
    threads,
    idle,
    schedules: [...schedules]
      .sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity))
      .map(({ id, projectId, name, nextRunAt }) => ({ id, projectId, name, nextRunAt })),
    pausedSchedules: pausedSchedules.map((row) => ({ id: row.id, projectId: row.projectId, name: row.name, runAt: row.runAt, missed: isMissed(row, now), error: row.error })),
    schedulesProblem,
    quietSince,
    paused: paused.map(({ threadId, title, pausedAt, wasRunning, ended, state, error }) => ({ id: threadId, title, pausedAt, wasRunning, ended, resuming: state === "resuming", error })),
    problem,
  };
}
