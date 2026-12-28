import { expect, test } from "vitest";
import type { Job } from "../host-contract";
import { buildOverview, type OverviewInput } from "../overview";

const job = (threadId: string, pid: number, cpu: number, kind: Job["kind"] = "job"): Job => ({ threadId, pid, startedAt: "x", name: `p${pid}`, count: 1, pids: [10], cpu, kind });
const build = (over: Partial<OverviewInput>) =>
  buildOverview({
    running: ["thr_kid1"],
    scan: { supported: true, cores: 8, jobs: [] },
    facts: new Map([["thr_root", null], ["thr_midd", "thr_root"], ["thr_kid1", "thr_midd"], ["thr_done", null]].map(([id, parentId]) => [id!, { id: id!, title: `T ${id}`, parentId: parentId! }])),
    paused: [], schedules: [], pausedSchedules: [], schedulesProblem: null, quietSince: null, busyCpu: 10, problem: null, now: 100_000, ...over,
  });

test("lists threads that work or keep the CPU busy, a child under its nearest listed ancestor", () => {
  const view = build({ running: ["thr_kid1", "thr_root"], scan: { supported: true, cores: 8, jobs: [job("thr_kid1", 1, 5, "agent"), job("thr_kid1", 2, 40), job("thr_done", 3, 90), job("thr_else", 4, 90)] } });
  expect(view.threads.map(({ id, depth, running, cpu, jobs }) => [id, depth, running, cpu, jobs.map((each) => each.pid)])).toEqual([
    ["thr_done", 0, false, 90, [3]],
    ["thr_root", 0, true, 0, []],
    ["thr_kid1", 1, true, 45, [2]],
  ]);
  // The total is what the rows add up to.
  expect(view.cpu).toBe(135);
});

test("an agent that spins in an idle thread is listed, a busy bb terminal or app is not work of the thread", () => {
  const jobs = [job("thr_done", 1, 90, "agent"), job("thr_root", 2, 90, "terminal"), job("thr_midd", 3, 90, "app")];
  const view = build({ scan: { supported: true, cores: 8, jobs } });
  expect(view.threads.map((each) => each.id)).toEqual(["thr_done", "thr_kid1"]);
  expect(view.idle.map((each) => [each.job.pid, each.job.app, each.job.busy])).toEqual([[3, true, false]]);
});

test("quiet processes of idle threads are apart, and a thread just paused does not count as working", () => {
  const paused = [{ threadId: "thr_done", title: "", parentId: null, wasRunning: true, pausedAt: 90_000, ended: [], state: "paused" as const, error: null }];
  const jobs = [job("thr_done", 3, 90), job("thr_root", 5, 0)];
  const view = build({ paused, scan: { supported: true, cores: 8, jobs } });
  expect(view.threads.map((each) => each.id)).toEqual(["thr_kid1"]);
  expect(view.idle.map((each) => [each.job.pid, each.job.busy])).toEqual([[3, true], [5, false]]);
  expect(build({ paused, now: 200_000, scan: { supported: true, cores: 8, jobs } }).threads.map((each) => each.id)).toEqual(["thr_done", "thr_kid1"]);
});

test("automations come nearest first, and a paused one whose only time has passed is missed", () => {
  const timed = (id: string, nextRunAt: number | null) => ({ id, projectId: "p", name: id, enabled: true, trigger: { triggerType: "schedule" as const }, nextRunAt });
  const row = (id: string, runAt: number | null) => ({ id, projectId: "p", name: id, runAt, pausedAt: 1, error: null });
  const view = build({ schedules: [timed("never", null), timed("late", 9), timed("soon", 3)], pausedSchedules: [row("past", 99_999), row("ahead", 100_001), row("daily", null)] });
  expect(view.schedules.map((each) => each.id)).toEqual(["soon", "late", "never"]);
  expect(view.pausedSchedules.map((each) => [each.id, each.missed])).toEqual([["past", true], ["ahead", false], ["daily", false]]);
});
