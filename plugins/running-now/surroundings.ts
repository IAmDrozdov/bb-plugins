// The machine side of the game mode: slows threads, stops and starts containers, closes and opens apps, finds the game.
import type { Container, Game } from "./host-contract";
import {
  closableApps,
  DOCKER_APP,
  findGame,
  LIST_APPS,
  manifestName,
  parseContainers,
  parseProcesses,
  parseStats,
  plainGameName,
  PS_FORMAT,
  QUIT_APP,
  STATS_FORMAT,
} from "./levers";
import { identity, type FoundJob } from "./processes";

export interface Around {
  platform: NodeJS.Platform;
  uid: number;
  bbPath: string;
  /** Never throws: a tool that is missing or hangs answers with a code other than 0. */
  run: (argv: string[], timeoutMs: number) => Promise<{ code: number; stdout: string; stderr: string }>;
  /** The jobs of every thread, read now. */
  jobs: () => Promise<FoundJob[]>;
  files: { list: (folder: string) => Promise<string[]>; read: (path: string) => Promise<string> };
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const PS = "/bin/ps";
const TASKPOLICY = "/usr/sbin/taskpolicy";
const SHORT_MS = 8_000;
/** `docker stop` gives a container ten seconds; the call itself needs some more. */
const CONTAINER_GRACE_S = 10;
const CONTAINERS_MS = 60_000;
const DOCKER_START_MS = 120_000;
/** Lists change slowly and are read every few seconds. */
const LIST_FRESH_MS = 10_000;
/** `docker stats` measures for two seconds. */
const STATS_FRESH_MS = 30_000;
const QUIT_WAIT_MS = 10_000;
const PARALLEL = 8;

export function createSurroundings(around: Around) {
  const { run } = around;
  const supported = around.platform === "darwin";
  /** Processes already slowed: the sweep touches only new ones. */
  let slowed = new Set<string>();
  const names = new Map<string, string>();
  let stats = new Map<string, { cpu: number; mem: number }>();
  let statsAt = -Infinity;
  let measuring = false;
  let lastApps = { at: -Infinity, text: "[]" };
  let lastContainers: { at: number; value: Container[] | null } = { at: -Infinity, value: null };
  const bbBundle = /^(.*?\.app)\//.exec(around.bbPath)?.[1] ?? null;

  const processes = async () => {
    const ps = await run([PS, "-x", "-U", String(around.uid), "-ww", "-o", "pid=,lstart=,comm="], SHORT_MS);
    if (ps.code !== 0) throw new Error("ps не ответил");
    return parseProcesses(ps.stdout);
  };

  async function containers(fresh: boolean): Promise<Container[] | null> {
    if (fresh || around.now() - lastContainers.at > LIST_FRESH_MS) {
      const ps = await run(["docker", "ps", "--no-trunc", "--format", PS_FORMAT], SHORT_MS);
      lastContainers = { at: around.now(), value: ps.code === 0 ? parseContainers(ps.stdout, stats) : null };
    }
    const { value } = lastContainers;
    if (value !== null && value.length > 0 && !measuring && around.now() - statsAt > STATS_FRESH_MS) {
      // Nobody waits for it: the list is there at once, its numbers come with the next look.
      measuring = true;
      void run(["docker", "stats", "--no-stream", "--no-trunc", "--format", STATS_FORMAT], SHORT_MS).then((answer) => {
        if (answer.code === 0) stats = parseStats(answer.stdout);
        statsAt = around.now();
        measuring = false;
      });
    }
    return value?.map((each) => ({ ...each, ...stats.get(each.id) })) ?? null;
  }

  async function appList(fresh: boolean): Promise<string> {
    if (fresh || around.now() - lastApps.at > LIST_FRESH_MS) {
      const listed = await run(["/usr/bin/osascript", "-l", "JavaScript", "-e", LIST_APPS], SHORT_MS);
      lastApps = { at: around.now(), text: listed.code === 0 ? listed.stdout : "[]" };
    }
    return lastApps.text;
  }

  async function each<T>(items: T[], work: (item: T) => Promise<void>) {
    const queue = [...items];
    await Promise.all(
      Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
        for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
      }),
    );
  }

  return {
    async game(folders: string[]): Promise<{ game: Game | null }> {
      if (!supported) return { game: null };
      const found = findGame(await processes(), folders);
      if (found === null) return { game: null };
      let name = plainGameName(found);
      if (found.steam !== null) {
        const { root, folder } = found.steam;
        const known = names.get(folder);
        if (known !== undefined) name = known;
        else {
          for (const file of (await around.files.list(root).catch(() => [])).filter((each) => /^appmanifest_\d+\.acf$/.test(each))) {
            const text = await around.files.read(`${root}/${file}`).catch(() => "");
            name = manifestName(text, folder) ?? name;
          }
          names.set(folder, name);
        }
      }
      return { game: { key: identity(found.row), name, pids: found.pids } };
    },

    async surroundings(folders: string[]) {
      if (!supported) return { apps: [], containers: null, window: [] };
      const [rows, text, running] = await Promise.all([processes(), appList(false), containers(false)]);
      const owned = new Set((await around.jobs()).flatMap((job) => job.pids));
      return {
        apps: closableApps(text, rows, { bb: bbBundle, folders }),
        containers: running,
        // bb's own window: not the agents that run inside the app's folder.
        window: bbBundle === null ? [] : rows.filter((row) => row.comm.startsWith(`${bbBundle}/`) && !owned.has(row.pid)).map((row) => row.pid),
      };
    },

    async slow(threadIds: string[], on: boolean): Promise<{ changed: number }> {
      if (!supported || threadIds.length === 0) return { changed: 0 };
      const wanted = new Set(threadIds);
      // A terminal and an app opened on the desktop are the user's own.
      const members = (await around.jobs()).filter((job) => wanted.has(job.threadId) && (job.kind === "agent" || job.kind === "job")).flatMap((job) => job.members);
      const next = on ? members.filter((member) => !slowed.has(identity(member))) : members;
      let changed = 0;
      await each(next, async (member) => {
        const { code } = await run([TASKPOLICY, on ? "-b" : "-B", "-p", String(member.pid)], SHORT_MS);
        // A process that has ended meanwhile fails, and needs nothing.
        if (code !== 0) return;
        changed += 1;
        if (on) slowed.add(identity(member));
        else slowed.delete(identity(member));
      });
      if (slowed.size > 5_000) slowed = new Set();
      return { changed };
    },

    async containers(ids: string[], action: "stop" | "start"): Promise<{ failed: string[]; missing: string[] }> {
      if (ids.length === 0) return { failed: [], missing: [] };
      const argv = action === "stop" ? ["docker", "stop", "-t", String(CONTAINER_GRACE_S), ...ids] : ["docker", "start", ...ids];
      const { code, stdout, stderr } = await run(argv, CONTAINERS_MS);
      lastContainers.at = -Infinity;
      if (code === 0) return { failed: [], missing: [] };
      // Docker prints the ids it has done and an error for each of the others.
      const done = new Set(stdout.split("\n").map((line) => line.trim()));
      const missing = ids.filter((id) => new RegExp(`No such container: ${id}`, "i").test(stderr));
      return { failed: ids.filter((id) => !done.has(id) && !missing.includes(id)), missing };
    },

    async apps(ids: string[], action: "quit" | "open", folders: string[]): Promise<{ left: string[] }> {
      if (!supported || ids.length === 0) return { left: [] };
      if (action === "open") {
        const left: string[] = [];
        for (const id of ids) {
          const argv = id === DOCKER_APP ? ["docker", "desktop", "start"] : ["/usr/bin/open", "-g", "-b", id];
          if ((await run(argv, id === DOCKER_APP ? DOCKER_START_MS : SHORT_MS)).code !== 0) left.push(id);
        }
        lastApps.at = -Infinity;
        lastContainers.at = -Infinity;
        return { left };
      }
      const running = async () => new Set(closableApps(await appList(true), await processes(), { bb: bbBundle, folders }).map((app) => app.id));
      // Only what the list offers may be closed: the caller can be any program on this machine.
      const before = await running();
      const wanted = ids.filter((id) => before.has(id));
      await each(wanted, async (id) => {
        if (id !== DOCKER_APP) return void (await run(["/usr/bin/osascript", "-l", "JavaScript", "-e", QUIT_APP, id], SHORT_MS));
        // Closing Docker would take running containers with it; no answer is not «none».
        if ((await containers(true))?.length === 0) await run(["docker", "desktop", "stop"], CONTAINERS_MS);
      });
      let left = wanted;
      for (let waited = 0; left.length > 0 && waited <= QUIT_WAIT_MS; waited += 1_000) {
        const now = await running();
        left = wanted.filter((id) => now.has(id));
        if (left.length > 0) await around.sleep(1_000);
      }
      return { left };
    },
  };
}
