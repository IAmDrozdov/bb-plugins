// The machine side: finds the processes of threads and ends the ones asked for, after checking them again.
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { availableParallelism, homedir } from "node:os";
import { join } from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract, type JobRef, type Scan } from "./host-contract";
import { endOrder, findJobs, identity, leadOf, parseArgs, parseOwners, parseRows, programName, type FoundJob, type Previous } from "./processes";
import { createSurroundings } from "./surroundings";

export interface Machine {
  platform: NodeJS.Platform;
  uid: number;
  cores: number;
  /** bb's program and this worker, one of its processes. */
  bb: { path: string; pid: number };
  ps: (args: string[]) => Promise<string>;
  signal: (pid: number, signal: "SIGTERM" | "SIGKILL") => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** Below a second a delta is mostly noise; much later it averages over what happened long ago. */
const DELTA_MIN_MS = 1_000;
const DELTA_MAX_MS = 20_000;
/** What a process gets to finish by itself before it is killed. */
const GRACE_MS = 3_000;
const GRACE_STEP_MS = 250;

export function createProcesses(machine: Machine) {
  let previous: Previous | null = null;

  async function read(): Promise<FoundJob[]> {
    const mine = ["-x", "-U", String(machine.uid), "-ww"];
    const [table, environments] = await Promise.all([
      machine.ps([...mine, "-o", "pid=,ppid=,lstart=,time=,%cpu=,comm="]),
      machine.ps([...mine, "-E", "-o", "pid=,command="]),
    ]);
    const now = machine.now();
    const rows = parseRows(table);
    const usable = previous !== null && now - previous.at >= DELTA_MIN_MS && now - previous.at <= DELTA_MAX_MS;
    const jobs = findJobs({ rows, owners: parseOwners(environments), bb: machine.bb, now, previous: usable ? previous : null });
    if (previous === null || now - previous.at >= DELTA_MIN_MS) previous = { at: now, cpuTime: new Map(rows.map((row) => [identity(row), row.cpuTime])) };
    if (jobs.length === 0) return [];
    const leads = jobs.map(leadOf);
    // `ps -p` fails when one of the pids is gone: names are not worth failing for.
    const args = parseArgs(await machine.ps(["-ww", "-o", "pid=,args=", "-p", leads.map((lead) => lead.pid).join(",")]).catch(() => ""));
    return jobs.map((job, index) => ({ ...job, name: programName(leads[index]!.comm, args.get(leads[index]!.pid)) }));
  }

  const supported = machine.platform === "darwin";

  return {
    jobs: async (): Promise<FoundJob[]> => (supported ? await read() : []),

    async scan(): Promise<Scan> {
      const jobs = supported ? await read() : [];
      return { supported, cores: machine.cores, jobs: jobs.map(({ members: _, cpu, ...job }) => ({ ...job, cpu: Math.round(cpu * 10) / 10 })) };
    },

    async end(wanted: JobRef[]): Promise<{ ended: { threadId: string; name: string }[] }> {
      if (!supported || wanted.length === 0) return { ended: [] };
      const refs = new Set(wanted.map((ref) => `${ref.threadId}/${identity(ref)}`));
      // Read again: what the page showed may have ended, and its pid may belong to something else now.
      const jobs = (await read()).filter((job) => (job.kind === "job" || job.kind === "app") && refs.has(`${job.threadId}/${identity(job)}`));
      const send = (pid: number, signal: "SIGTERM" | "SIGKILL") => {
        try {
          machine.signal(pid, signal);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      };
      const left = new Set<string>();
      for (const job of jobs)
        for (const member of endOrder(job)) {
          left.add(identity(member));
          send(member.pid, "SIGTERM");
        }
      const alive = async () => parseRows(await machine.ps(["-x", "-U", String(machine.uid), "-o", "pid=,ppid=,lstart=,time=,%cpu=,comm="])).filter((row) => left.has(identity(row)));
      let rest = left.size === 0 ? [] : await alive();
      for (let waited = 0; rest.length > 0 && waited < GRACE_MS; waited += GRACE_STEP_MS) {
        await machine.sleep(GRACE_STEP_MS);
        rest = await alive();
      }
      for (const row of rest) send(row.pid, "SIGKILL");
      return { ended: jobs.map(({ threadId, name }) => ({ threadId, name })) };
    },
  };
}

const processes = createProcesses({
  platform: process.platform,
  uid: process.getuid?.() ?? -1,
  cores: availableParallelism(),
  bb: { path: process.execPath, pid: process.pid },
  ps: (args) =>
    new Promise((resolve, reject) => {
      // The output holds environments: an error must not carry it along.
      execFile("/bin/ps", args, { env: { LC_ALL: "C" }, maxBuffer: 64 * 1024 * 1024, timeout: 10_000 }, (error, stdout) =>
        error === null ? resolve(stdout) : reject(new Error(`ps: ${error.code ?? error.signal ?? "failed"}`)),
      );
    }),
  signal: (pid, signal) => void process.kill(pid, signal),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: Date.now,
});

/** Docker may live in folders that a daemon's PATH does not have. */
const TOOL_PATH = [process.env.PATH, "/usr/local/bin", "/opt/homebrew/bin", join(homedir(), ".docker", "bin"), "/usr/bin", "/bin"].filter(Boolean).join(":");
const surroundings = createSurroundings({
  platform: process.platform,
  uid: process.getuid?.() ?? -1,
  bbPath: process.execPath,
  run: (argv, timeoutMs) =>
    new Promise((resolve) => {
      const [program, ...args] = argv;
      execFile(program!, args, { env: { ...process.env, PATH: TOOL_PATH, LC_ALL: "C" }, maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs }, (error, stdout, stderr) =>
        resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, stdout, stderr }),
      );
    }),
  jobs: () => processes.jobs(),
  files: { list: (folder) => readdir(folder), read: (path) => readFile(path, "utf8") },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: Date.now,
});

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    scan: () => processes.scan(),
    end: ({ jobs }) => processes.end(jobs),
    game: ({ folders }) => surroundings.game(folders),
    surroundings: ({ folders }) => surroundings.surroundings(folders),
    slow: ({ threadIds, on }) => surroundings.slow(threadIds, on),
    containers: ({ ids, action }) => surroundings.containers(ids, action),
    apps: ({ ids, action, folders }) => surroundings.apps(ids, action, folders),
  },
});
