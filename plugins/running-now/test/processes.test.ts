import { expect, test } from "vitest";
import { endOrder, findJobs, identity, leadOf, parseOwners, parseRows, programName, type Row } from "../processes";

const BB = "/Applications/bb.app/Contents/MacOS/bb";
const START = "Mon Jan 5 10:00:00 2026";
const row = (pid: number, ppid: number, comm: string, pcpu = 0, cpuTime = 0): Row => ({ pid, ppid, comm, pcpu, cpuTime, startedAt: START });
const find = (rows: Row[], owners: [number, string][], previous: Parameters<typeof findJobs>[0]["previous"] = null, bb = { path: BB, pid: 100 }) =>
  findJobs({ rows, owners: new Map(owners), bb, now: 10_000, previous });

test("reads ps rows with spaces in the path and days of CPU time", () => {
  const text = `  501     1 Mon Jan  5 10:00:00 2026       0:01.50   3.2 /Applications/My App.app/Contents/MacOS/My App\n  502   501 Mon Jan  5 10:00:01 2026  1-02:00:01.00  99.0 /bin/zsh\nnoise\n`;
  expect(parseRows(text)).toEqual([
    { pid: 501, ppid: 1, startedAt: START, cpuTime: 1.5, pcpu: 3.2, comm: "/Applications/My App.app/Contents/MacOS/My App" },
    { pid: 502, ppid: 501, startedAt: "Mon Jan 5 10:00:01 2026", cpuTime: 93_601, pcpu: 99, comm: "/bin/zsh" },
  ]);
});

test("takes only the thread id out of an environment, the last one, and only a well-formed one", () => {
  const text = [
    "10 node run.js BB_THREAD_ID=thr_fromargs1 HOME=/Users/me TOKEN=secret BB_THREAD_ID=thr_aaaa11 PATH=/bin",
    "11 node run.js HOME=/Users/me",
    "12 node BB_THREAD_ID=../../etc",
  ].join("\n");
  expect([...parseOwners(text)]).toEqual([[10, "thr_aaaa11"]]);
});

test("the agent is not a job, what it starts and what it leaves behind are", () => {
  const jobs = find(
    [
      row(100, 1, BB),
      row(200, 100, "/opt/bin/claude", 5),
      row(300, 200, "/bin/zsh"),
      row(301, 300, "/usr/bin/python3", 80),
      row(400, 1, "/usr/bin/python3", 95),
      row(500, 1, "/Applications/Game.app/Contents/MacOS/game", 300),
    ],
    [[200, "thr_aaaa11"], [301, "thr_aaaa11"], [400, "thr_aaaa11"]],
  );
  expect(jobs.map(({ pid, count, cpu, kind }) => ({ pid, count, cpu, kind }))).toEqual([
    { pid: 200, count: 1, cpu: 5, kind: "agent" },
    { pid: 300, count: 2, cpu: 80, kind: "job" },
    { pid: 400, count: 1, cpu: 95, kind: "job" },
  ]);
});

test("an orphaned shell whose environment macOS hides goes with its child; a terminal's shell does not", () => {
  const jobs = find(
    [row(50, 1, "/Applications/Term.app/Contents/MacOS/Term"), row(60, 1, "/bin/bash"), row(61, 60, "/usr/bin/node", 40), row(70, 50, "/bin/zsh"), row(71, 70, "/usr/bin/node", 40)],
    [[61, "thr_aaaa11"], [71, "thr_bbbb22"]],
  );
  expect(jobs.map((job) => [job.threadId, job.pid, job.count])).toEqual([["thr_aaaa11", 60, 2], ["thr_bbbb22", 71, 1]]);
});

test("the agent's own parts are not jobs: a wrapped binary, MCP servers; its shell commands are", () => {
  const jobs = find(
    [
      row(100, 1, BB),
      row(200, 100, "/usr/bin/node", 1),
      row(210, 200, "/opt/lib/agent-native", 2),
      row(220, 210, "npm exec some-mcp", 30),
      row(221, 220, "/usr/bin/node", 40),
      row(230, 210, "/bin/zsh"),
      row(231, 230, "/usr/bin/python3", 80),
    ],
    [[200, "thr_aaaa11"]],
  );
  expect(jobs.map(({ pid, count, cpu, kind }) => ({ pid, count, cpu, kind }))).toEqual([
    { pid: 200, count: 4, cpu: 73, kind: "agent" },
    { pid: 230, count: 2, cpu: 80, kind: "job" },
  ]);
});

test("everything in a bb terminal is the user's", () => {
  const jobs = find([row(100, 1, BB), row(200, 100, "/bin/zsh"), row(201, 200, "/usr/bin/node", 5), row(202, 201, "/bin/sh"), row(203, 202, "/usr/bin/node", 90)], [[200, "thr_aaaa11"]]);
  expect(jobs.map(({ pid, count, kind }) => [pid, count, kind])).toEqual([[200, 4, "terminal"]]);
});

test("an app the agent opened is marked as one; Python, an app bundle too, is not", () => {
  const jobs = find(
    [row(300, 1, "/Applications/Browser.app/Contents/MacOS/Browser", 90), row(301, 300, "/Applications/Browser.app/Contents/Frameworks/Helper", 90), row(400, 1, "/opt/Python.framework/Versions/3.14/Resources/Python.app/Contents/MacOS/Python", 90)],
    [[300, "thr_aaaa11"], [301, "thr_aaaa11"], [400, "thr_aaaa11"]],
  );
  expect(jobs.map(({ pid, count, kind }) => [pid, count, kind])).toEqual([[300, 2, "app"], [400, 1, "job"]]);
});

test("bb itself is never part of a job, even when an agent restarted it", () => {
  expect(find([row(100, 1, BB, 50), row(101, 100, BB, 50)], [[100, "thr_aaaa11"], [101, "thr_aaaa11"]])).toEqual([]);
});

test("a bb that runs as plain node is told apart from the node programs of threads", () => {
  const node = "/usr/bin/node";
  const jobs = find(
    [row(100, 1, node), row(150, 100, node), row(200, 150, node, 5), row(300, 1, node, 90)],
    [[100, "thr_aaaa11"], [200, "thr_aaaa11"], [300, "thr_aaaa11"]],
    null,
    { path: node, pid: 100 },
  );
  expect(jobs.map(({ pid, kind }) => [pid, kind])).toEqual([[200, "agent"], [300, "job"]]);
});

test("load is measured since the last look; a process born since then counts from its start", () => {
  const old = row(400, 1, "/usr/bin/python3", 3, 12);
  const fresh = row(401, 400, "/usr/bin/python3", 1, 1);
  const [job] = find([old, fresh], [[400, "thr_aaaa11"]], { at: 8_000, cpuTime: new Map([[identity(old), 11]]) });
  expect(job!.cpu).toBeCloseTo(100);
});

test("a job is called after its busiest program, by script name and without arguments", () => {
  const [job] = find([row(300, 1, "/bin/zsh", 90), row(301, 300, "/usr/bin/python3", 10), row(302, 301, "/usr/bin/python3", 60)], [[300, "thr_aaaa11"]]);
  expect(leadOf(job!).pid).toBe(302);
  expect(endOrder(job!).map((member) => member.pid)).toEqual([300, 301, 302]);
  expect(programName("/usr/bin/python3", "/usr/bin/python3 -u /work/tools/scan.py --token abc")).toBe("scan.py");
  expect(programName("/opt/My Tools/python3", "/opt/My Tools/python3 -m pytest -q")).toBe("pytest");
  expect(programName("/usr/bin/node", "node -e process.env.SECRET")).toBe("node");
  expect(programName("/usr/bin/make", "make deploy TOKEN=abc")).toBe("make");
});
