import { expect, test } from "vitest";
import { createProcesses, type Machine } from "../host";

const START = "Mon Jan  5 10:00:00 2026";
interface Fake { pid: number; ppid: number; comm: string; pcpu: number; owner?: string; start?: string; stubborn?: boolean }

function machine(list: Fake[], platform: NodeJS.Platform = "darwin") {
  const signals: [number, string][] = [];
  const fake: Machine = {
    platform, uid: 501, cores: 8, bb: { path: "/bb", pid: 9 }, now: () => 0, sleep: async () => undefined,
    ps: async (args) => {
      if (args.includes("-E")) return list.map((each) => `${each.pid} ${each.comm} HOME=/x${each.owner ? ` BB_THREAD_ID=${each.owner}` : ""}`).join("\n");
      if (args.includes("pid=,args=")) return list.map((each) => `${each.pid} ${each.comm} work.py`).join("\n");
      return list.map((each) => `${each.pid} ${each.ppid} ${each.start ?? START} 0:01.00 ${each.pcpu} ${each.comm}`).join("\n");
    },
    signal: (pid, signal) => {
      signals.push([pid, signal]);
      const at = list.findIndex((each) => each.pid === pid);
      if (at < 0) throw Object.assign(new Error("gone"), { code: "ESRCH" });
      if (signal === "SIGKILL" || !list[at]!.stubborn) list.splice(at, 1);
    },
  };
  return { processes: createProcesses(fake), signals };
}
const ref = (pid: number, startedAt = "Mon Jan 5 10:00:00 2026", threadId = "thr_aaaa11") => ({ pid, startedAt, threadId });

test("ends a job with everything under it, and kills what does not listen", async () => {
  const { processes, signals } = machine([
    { pid: 10, ppid: 1, comm: "/usr/bin/python3", pcpu: 90, owner: "thr_aaaa11" },
    { pid: 11, ppid: 10, comm: "/usr/bin/python3", pcpu: 5, owner: "thr_aaaa11", stubborn: true },
    { pid: 12, ppid: 1, comm: "/usr/bin/python3", pcpu: 90, owner: "thr_bbbb22" },
  ]);
  expect(await processes.end([ref(10)])).toEqual({ ended: [{ threadId: "thr_aaaa11", name: "work.py" }] });
  expect(signals).toEqual([[10, "SIGTERM"], [11, "SIGTERM"], [11, "SIGKILL"]]);
});

test("leaves alone a pid that came back, another thread's process and the agent itself", async () => {
  const { processes, signals } = machine([
    { pid: 9, ppid: 1, comm: "/bb", pcpu: 1 },
    { pid: 10, ppid: 1, comm: "/usr/bin/python3", pcpu: 90, owner: "thr_aaaa11", start: "Mon Jan  5 11:00:00 2026" },
    { pid: 12, ppid: 1, comm: "/usr/bin/python3", pcpu: 90, owner: "thr_bbbb22" },
    { pid: 13, ppid: 9, comm: "/opt/bin/claude", pcpu: 90, owner: "thr_aaaa11" },
    { pid: 14, ppid: 1, comm: "/usr/bin/python3", pcpu: 90 },
  ]);
  expect(await processes.end([ref(10), ref(12), ref(13), ref(14), ref(99)])).toEqual({ ended: [] });
  expect(signals).toEqual([]);
});

test("reports no processes where they do not tell their thread", async () => {
  expect(await machine([{ pid: 10, ppid: 1, comm: "/x", pcpu: 90, owner: "thr_aaaa11" }], "linux").processes.scan()).toEqual({ supported: false, cores: 8, jobs: [] });
});
