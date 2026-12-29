import { expect, test } from "vitest";
import type { Job } from "../host-contract";
import { buildOverview, type OverviewInput, type ThreadNow } from "../overview";

const job = (threadId: string, pid: number, cpu: number, kind: Job["kind"] = "job"): Job => ({ threadId, pid, startedAt: "x", name: `p${pid}`, count: 1, pids: [10], cpu, kind });
const TREE: [string, string | null][] = [["thr_root", null], ["thr_midd", "thr_root"], ["thr_kid1", "thr_midd"], ["thr_done", null]];
/** Made in the order of the list. */
const facts = (over: Record<string, Partial<ThreadNow>> = {}) =>
  new Map(TREE.map(([id, parentId], index): [string, ThreadNow] => [id, { id, title: `T ${id}`, parentId, createdAt: index, since: 50, waits: false, background: false, ...over[id] }]));
const build = (over: Partial<OverviewInput>) =>
  buildOverview({
    running: ["thr_kid1"], scan: { supported: true, cores: 8, jobs: [] }, facts: facts(),
    paused: [], schedules: [], pausedSchedules: [], schedulesProblem: null, quietSince: null, busyCpu: 10, problem: null, now: 100_000, ...over,
  });
const held = (threadId: string, state: "paused" | "resuming" = "paused") => ({ threadId, title: `Kept ${threadId}`, parentId: null, wasRunning: true, pausedAt: 90_000, ended: [], state, error: null });

test("lists threads that work or keep the CPU busy, a child under its nearest listed ancestor", () => {
  const view = build({ running: ["thr_kid1", "thr_root"], scan: { supported: true, cores: 8, jobs: [job("thr_kid1", 1, 5, "agent"), job("thr_kid1", 2, 40), job("thr_done", 3, 90), job("thr_else", 4, 90)] } });
  expect(view.threads.map(({ id, depth, state, since, cpu, jobs }) => [id, depth, state, since, cpu, jobs.map((each) => each.pid)])).toEqual([
    ["thr_done", 0, "background", null, 90, [3]],
    ["thr_root", 0, "running", 50, 0, []],
    ["thr_kid1", 1, "running", 50, 45, [2]],
  ]);
  // The total is what the rows add up to.
  expect(view.cpu).toBe(135);
});

test("a thread with a question waits, and one with a background command works even when the command is quiet", () => {
  const view = build({ facts: facts({ thr_kid1: { waits: true }, thr_done: { background: true } }), scan: { supported: true, cores: 8, jobs: [job("thr_done", 3, 0)] } });
  expect(view.threads.map((each) => [each.id, each.state])).toEqual([["thr_done", "background"], ["thr_kid1", "waiting"]]);
  expect(view.idle).toEqual([]);
});

test("a row keeps its place when its load changes or it is paused", () => {
  const order = (over: Partial<OverviewInput>) => build({ running: ["thr_root", "thr_done"], ...over }).threads.map((each) => each.id);
  expect(order({})).toEqual(["thr_done", "thr_root"]);
  expect(order({ scan: { supported: true, cores: 8, jobs: [job("thr_root", 1, 90)] } })).toEqual(["thr_done", "thr_root"]);
  expect(order({ running: ["thr_root"], paused: [held("thr_done")] })).toEqual(["thr_done", "thr_root"]);
});

test("a paused thread is listed with what its processes still take, also when bb no longer tells about it", () => {
  const view = build({ running: [], paused: [held("thr_done"), held("thr_gone", "resuming")], scan: { supported: true, cores: 8, jobs: [job("thr_done", 3, 90)] } });
  expect(view.threads.map(({ id, title, state, since, cpu }) => [id, title, state, since, cpu])).toEqual([
    ["thr_done", "T thr_done", "paused", 90_000, 90],
    ["thr_gone", "Kept thr_gone", "resuming", 90_000, 0],
  ]);
});

test("an agent that spins in an idle thread is listed, a busy bb terminal or app is not work of the thread", () => {
  const jobs = [job("thr_done", 1, 90, "agent"), job("thr_root", 2, 90, "terminal"), job("thr_midd", 3, 90, "app"), job("thr_root", 5, 0)];
  const view = build({ scan: { supported: true, cores: 8, jobs } });
  expect(view.threads.map((each) => each.id)).toEqual(["thr_done", "thr_kid1"]);
  expect(view.idle.map((each) => [each.job.pid, each.job.app, each.job.busy])).toEqual([[3, true, false], [5, false, false]]);
});

test("automations come nearest first, and a paused one whose only time has passed is missed", () => {
  const timed = (id: string, nextRunAt: number | null) => ({ id, projectId: "p", name: id, enabled: true, trigger: { triggerType: "schedule" as const }, nextRunAt });
  const row = (id: string, runAt: number | null) => ({ id, projectId: "p", name: id, runAt, pausedAt: 1, error: null });
  const view = build({ schedules: [timed("never", null), timed("late", 9), timed("soon", 3)], pausedSchedules: [row("past", 99_999), row("ahead", 100_001), row("daily", null)] });
  expect(view.schedules.map((each) => each.id)).toEqual(["soon", "late", "never"]);
  expect(view.pausedSchedules.map((each) => [each.id, each.missed])).toEqual([["past", true], ["ahead", false], ["daily", false]]);
});
