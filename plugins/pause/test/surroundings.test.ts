import { expect, test } from "vitest";
import type { FoundJob } from "../processes";
import { createSurroundings, type Around } from "../surroundings";

const START = "Mon Jan 5 10:00:00 2026";
const member = (pid: number) => ({ pid, ppid: 1, startedAt: START, cpuTime: 0, pcpu: 0, comm: "/x", cpu: 0 });
const job = (threadId: string, kind: FoundJob["kind"], pids: number[]): FoundJob => ({ threadId, kind, pid: pids[0]!, startedAt: START, name: "x", count: pids.length, cpu: 0, pids, members: pids.map(member) });
const ID = "a".repeat(64);
const OTHER = "b".repeat(64);

function setup(answers: (argv: string[]) => string | number | { code: number; stdout: string; stderr: string } | undefined, jobs: FoundJob[] = []) {
  const calls: string[] = [];
  let now = 1_000_000;
  const around: Around = {
    platform: "darwin",
    uid: 501,
    bbPath: "/Applications/bb.app/Contents/Resources/bb-app",
    run: async (argv) => {
      calls.push(argv.filter((word) => !word.includes("ObjC")).join(" "));
      const answer = answers(argv) ?? "";
      return typeof answer === "string" ? { code: 0, stdout: answer, stderr: "" } : typeof answer === "number" ? { code: answer, stdout: "", stderr: "" } : answer;
    },
    jobs: async () => jobs,
    files: { list: async () => ["appmanifest_1.acf", "other.txt"], read: async () => `"name" "Acme Quest"\n"installdir" "quest"` },
    sleep: async (ms) => void (now += ms),
    now: () => now,
  };
  return { calls, surroundings: createSurroundings(around) };
}
const table = (lines: [number, string][]) => lines.map(([pid, comm]) => `${pid} ${START} ${comm}`).join("\n");

test("slows an agent and its commands, new processes only, and never a terminal", async () => {
  const jobs = [job("thr_aaaa", "agent", [1, 2]), job("thr_aaaa", "job", [3]), job("thr_aaaa", "terminal", [4]), job("thr_bbbb", "agent", [5])];
  const { surroundings, calls } = setup(() => "", jobs);
  expect(await surroundings.slow(["thr_aaaa"], true)).toEqual({ changed: 3 });
  jobs.push(job("thr_aaaa", "job", [6]));
  expect(await surroundings.slow(["thr_aaaa"], true)).toEqual({ changed: 1 });
  expect(calls).toEqual([1, 2, 3, 6].map((pid) => `/usr/sbin/taskpolicy -b -p ${pid}`));
  calls.length = 0;
  expect(await surroundings.slow(["thr_aaaa"], false)).toEqual({ changed: 4 });
  expect(calls).toEqual([1, 2, 3, 6].map((pid) => `/usr/sbin/taskpolicy -B -p ${pid}`));
});

test("names the game by Steam's manifest", async () => {
  const { surroundings } = setup((argv) => (argv[0] === "/bin/ps" ? table([[9, "/S/steamapps/common/quest/quest"]]) : ""));
  expect(await surroundings.game(["/steamapps/common/"])).toEqual({ game: { key: `9@${START}`, name: "Acme Quest", pids: [9] } });
});

test("closes only what the list offers, and says what stayed", async () => {
  let open = true;
  const { surroundings, calls } = setup((argv) => {
    if (argv[0] === "/bin/ps") return table([[1, "/Applications/Chat.app/Contents/MacOS/Chat"], [2, "/Applications/Mail.app/Contents/MacOS/Mail"]].slice(open ? 0 : 1) as [number, string][]);
    if (argv.at(-1) === "com.acme.chat") open = false;
    return argv.length === 5 ? JSON.stringify([["com.acme.chat", "Chat", "/Applications/Chat.app", 0], ["com.acme.mail", "Mail", "/Applications/Mail.app", 0]]) : "";
  });
  expect(await surroundings.apps(["com.acme.chat", "com.acme.mail", "com.apple.finder"], "quit", [])).toEqual({ left: ["com.acme.mail"] });
  expect(calls.filter((call) => / com\.[\w.]+$/.test(call)).map((call) => call.split(" ").at(-1))).toEqual(["com.acme.chat", "com.acme.mail"]);
});

test("Docker with a running container is not closed", async () => {
  const { surroundings, calls } = setup((argv) => {
    if (argv[0] === "/bin/ps") return table([[1, "/Applications/Docker.app/Contents/MacOS/com.docker.backend"]]);
    if (argv[1] === "ps") return `${ID}\ttask101-pg\t\t`;
    return argv[0] === "/usr/bin/osascript" ? JSON.stringify([["com.docker.docker", "Docker", "/Applications/Docker.app", 1]]) : "";
  });
  expect(await surroundings.apps(["com.docker.docker"], "quit", [])).toEqual({ left: ["com.docker.docker"] });
  expect(calls).not.toContain("docker desktop stop");
});

test("tells a container that is gone from one that failed", async () => {
  const { surroundings } = setup(() => ({ code: 1, stdout: "", stderr: `Error response from daemon: No such container: ${ID}\nError: port is taken` }));
  expect(await surroundings.containers([ID, OTHER], "start")).toEqual({ failed: [OTHER], missing: [ID] });
});

test("Docker that does not answer is not closed: its containers are unknown, not gone", async () => {
  const { surroundings, calls } = setup((argv) => {
    if (argv[0] === "/bin/ps") return table([[1, "/Applications/Docker.app/Contents/MacOS/com.docker.backend"]]);
    if (argv[0] === "docker") return 1;
    return argv[0] === "/usr/bin/osascript" ? JSON.stringify([["com.docker.docker", "Docker", "/Applications/Docker.app", 1]]) : "";
  });
  expect(await surroundings.apps(["com.docker.docker"], "quit", [])).toEqual({ left: ["com.docker.docker"] });
  expect(calls).not.toContain("docker desktop stop");
});

test("bb's window is bb without the agents in it, and Docker that does not answer is not an empty list", async () => {
  const { surroundings } = setup(
    (argv) => (argv[0] === "/bin/ps" ? table([[1, "/Applications/bb.app/Contents/MacOS/bb"], [2, "/Applications/bb.app/Contents/Frameworks/bb Helper"], [3, "/Applications/bb.app/Contents/Resources/claude"]]) : argv[0] === "docker" ? 1 : "[]"),
    [job("thr_aaaa", "agent", [3])],
  );
  expect(await surroundings.surroundings([])).toEqual({ apps: [], containers: null, window: [1, 2] });
});
