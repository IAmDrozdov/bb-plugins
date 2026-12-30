// The host side on real git repositories in a temporary home folder; Docker, gh and lsof are faked.
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDiskHost, dockerBytes, dockerTime, explainRefusal, parseWorktreeList, type CleanRequest, type RunResult } from "./disk-host";
import { scanSchema, type DiskItem } from "./disk-model";

const DAY = 86_400_000;

function real(argv: string[], cwd?: string): Promise<RunResult> {
  return new Promise((done) => {
    const [bin, ...args] = argv;
    execFile(bin as string, args, { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } }, (error, stdout, stderr) =>
      done({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, stdout: String(stdout), stderr: String(stderr) }),
    );
  });
}
const gitIn = async (cwd: string, ...args: string[]) => {
  const result = await real(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-C", cwd, ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
};

interface Container {
  id: string;
  name: string;
  status: string;
  finishedAt: string;
  mounts: { Type: string; Name: string }[];
}
let tmp: string;
let home: string;
let repo: string;
let state: {
  prs: { number: number; state: string; headRefName: string; headRefOid: string; url: string }[];
  ghDown: boolean;
  cwds: string[];
  dockerUp: boolean;
  /** git status --ignored is cut short, as by a timeout. */
  ignoredFails: boolean;
  buildCache: { InUse: string; LastUsedAt: string; Size: string }[];
  containers: Container[];
  volumes: { Name: string; Size: string; Labels: string }[];
};
let calls: string[][];
let savedConfigDir: string | undefined;

function host(offsetDays = 10) {
  return createDiskHost({
    home,
    caseInsensitive: process.platform === "darwin",
    now: () => Date.now() + offsetDays * DAY,
    run: async (argv, options) => {
      calls.push(argv);
      const [bin, ...args] = argv;
      if (bin === "gh") return state.ghDown ? { code: 1, stdout: "", stderr: "gh: not logged in" } : { code: 0, stdout: JSON.stringify(state.prs), stderr: "" };
      if (bin === "lsof") return { code: 0, stdout: state.cwds.map((cwd, index) => `p${index + 1}\nfcwd\nn${cwd}`).join("\n"), stderr: "" };
      if (bin === "/usr/bin/which") return { code: 1, stdout: "", stderr: "" };
      if (bin === "docker") return docker(args);
      if (state.ignoredFails && argv.includes("--ignored=matching")) return { code: -1, stdout: "", stderr: "timed out" };
      return real(argv, options?.cwd);
    },
  });
}

function docker(args: string[]): RunResult {
  const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
  if (!state.dockerUp) return { code: 1, stdout: "", stderr: "Cannot connect to the Docker daemon" };
  const [verb, ...rest] = args;
  if (verb === "info") return ok("27.0\n");
  if (verb === "system") return ok(JSON.stringify({ Images: [], Containers: [], Volumes: state.volumes, BuildCache: state.buildCache }));
  if (verb === "ps") return ok(state.containers.map((c) => c.id).join("\n"));
  if (verb === "inspect")
    return ok(JSON.stringify(state.containers.filter((c) => rest.includes(c.id)).map((c) => ({ Name: `/${c.name}`, State: { Status: c.status, FinishedAt: c.finishedAt }, Mounts: c.mounts }))));
  if (verb === "rm" && rest[0] === "-v") {
    const container = state.containers.find((c) => c.name === rest[1]);
    if (container === undefined) return { code: 1, stdout: "", stderr: "No such container" };
    if (container.status === "running") return { code: 1, stdout: "", stderr: "container is running" };
    state.containers = state.containers.filter((c) => c !== container);
    return ok(`${rest[1]}\n`);
  }
  if (verb === "volume" && rest[0] === "rm") {
    state.volumes = state.volumes.filter((volume) => volume.Name !== rest[1]);
    return ok(`${rest[1]}\n`);
  }
  return { code: 1, stdout: "", stderr: `unexpected docker ${args.join(" ")}` };
}

/** A linked worktree on its own branch with one commit, its PR merged at that commit. */
async function addWorktree(path: string, branch: string, merged = true) {
  mkdirSync(join(path, ".."), { recursive: true });
  await gitIn(repo, "worktree", "add", "-b", branch, path);
  writeFileSync(join(path, `${branch.replace(/\W/g, "_")}.txt`), "work\n");
  await gitIn(path, "add", "-A");
  await gitIn(path, "commit", "-m", "work");
  const head = await gitIn(path, "rev-parse", "HEAD");
  if (merged) state.prs.push({ number: state.prs.length + 1, state: "MERGED", headRefName: branch, headRefOid: head, url: `https://github.com/acme/proj/pull/${state.prs.length + 1}` });
  return head;
}

const layout = { runsFolder: "agent_runs", standPrefixes: ["task", "job"], archive: "~/transcripts" };
const roots = () => [join(home, "work"), join(home, "side")];
const scan = (h = host()) => h.scan({ roots: roots(), inUse: [], layout });
const find = (items: DiskItem[], id: string) => {
  const found = items.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`no item ${id} in ${items.map((entry) => entry.id).join(", ")}`);
  return found;
};
const request = (entry: DiskItem): CleanRequest => ({
  id: entry.id,
  title: entry.title,
  bytes: entry.bytes,
  fingerprint: entry.fingerprint,
  group: entry.group === "safe" ? "safe" : "ask",
  action: entry.action!,
});
const ranForced = () => calls.filter((argv) => argv.includes("--force") || argv[0] === "rm" || (argv[0] === "docker" && argv.includes("-f") && argv[1] !== "builder" && argv[1] !== "image"));

beforeEach(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "disk-host-")));
  home = join(tmp, "home");
  repo = join(home, "work", "proj");
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(home, "side"), { recursive: true });
  state = { prs: [], ghDown: false, cwds: [], dockerUp: false, ignoredFails: false, buildCache: [], containers: [], volumes: [] };
  calls = [];
  savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
  await gitIn(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "proj\n");
  writeFileSync(join(repo, ".gitignore"), ".env\nnode_modules/\n");
  await gitIn(repo, "add", "-A");
  await gitIn(repo, "commit", "-q", "-m", "init");
  await gitIn(repo, "remote", "add", "origin", "https://github.com/acme/proj.git");
});
afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
  rmSync(tmp, { recursive: true, force: true });
});

describe("worktrees on real git", () => {
  it("removes a merged, clean, idle worktree with plain git worktree remove and keeps its branch", async () => {
    const path = join(home, "work", "agents", "worktrees", "x");
    await addWorktree(path, "feature/x");
    mkdirSync(join(path, "node_modules", "pkg"), { recursive: true });
    const entry = find((await scan()).items, `wt:${path}`);
    expect(entry).toMatchObject({ group: "safe", action: { kind: "worktree", repo, path } });

    const [result] = await host().clean([request(entry)], { roots: roots(), inUse: [], layout });
    expect(result).toMatchObject({ outcome: "removed" });
    expect(existsSync(path)).toBe(false);
    expect(await gitIn(repo, "branch", "--list", "feature/x")).toContain("feature/x");
    expect(calls).toContainEqual(["git", "-C", repo, "worktree", "remove", path]);
    expect(ranForced()).toEqual([]);
  });

  it("refuses a worktree that got a new file after the scan, and leaves it", async () => {
    const path = join(home, "work", "agents", "worktrees", "x");
    await addWorktree(path, "feature/x");
    const entry = find((await scan()).items, `wt:${path}`);
    writeFileSync(join(path, "notes.md"), "не потерять\n");

    const [result] = await host().clean([request(entry)], { roots: roots(), inUse: [], layout });
    expect(result).toMatchObject({ outcome: "refused" });
    expect(result!.message).toMatch(/незакоммиченные/);
    expect(readFileSync(join(path, "notes.md"), "utf8")).toBe("не потерять\n");
    expect(calls.some((argv) => argv.includes("remove"))).toBe(false);
  });

  it("refuses a worktree whose HEAD moved after the scan", async () => {
    const path = join(home, "work", "agents", "worktrees", "x");
    await addWorktree(path, "feature/x");
    const entry = find((await scan()).items, `wt:${path}`);
    writeFileSync(join(path, "more.txt"), "more\n");
    await gitIn(path, "add", "-A");
    await gitIn(path, "commit", "-m", "more");

    const [result] = await host().clean([request(entry)], { roots: roots(), inUse: [], layout });
    expect(result!.outcome).toBe("refused");
    expect(existsSync(path)).toBe(true);
  });

  it("keeps a worktree with an ignored file of its own, since git would delete it; the same file as the main checkout's is fine", async () => {
    const path = join(home, "work", "agents", "worktrees", "x");
    const head = await addWorktree(path, "feature/x");
    writeFileSync(join(repo, ".env"), "SECRET=main\n");
    writeFileSync(join(path, ".env"), "SECRET=local\n");
    const kept = find((await scan()).items, `wt:${path}`);
    expect(kept).toMatchObject({ group: "keep", action: null });
    expect(kept.reasons.join(" ")).toContain(".env");

    // Even a request the page never offered stops at the guard.
    const forged: CleanRequest = { id: kept.id, title: "x", bytes: 0, fingerprint: `${head}|feature/x`, group: "ask", action: { kind: "worktree", repo, path, head } };
    expect((await host().clean([forged], { roots: roots(), inUse: [], layout }))[0]!.outcome).toBe("refused");
    expect(readFileSync(join(path, ".env"), "utf8")).toBe("SECRET=local\n");

    writeFileSync(join(path, ".env"), "SECRET=main\n");
    expect(find((await scan()).items, `wt:${path}`).group).toBe("safe");
  });

  it("keeps a worktree when git could not list its ignored files", async () => {
    const path = join(home, "work", "agents", "worktrees", "x");
    await addWorktree(path, "feature/x");
    state.ignoredFails = true;
    expect(find((await scan()).items, `wt:${path}`)).toMatchObject({ group: "keep", action: null });
  });

  it("refuses a safe worktree that a fresh read finds only worth asking about", async () => {
    const path = join(home, "work", "agents", "worktrees", "x");
    await addWorktree(path, "feature/x");
    const entry = find((await scan()).items, `wt:${path}`);
    expect(entry.group).toBe("safe");
    state.prs[0]!.state = "OPEN";
    const [result] = await host().clean([request(entry)], { roots: roots(), inUse: [], layout });
    expect(result).toMatchObject({ outcome: "refused" });
    expect(result!.message).toMatch(/Теперь это «спросить»/);
    expect(existsSync(path)).toBe(true);
  });

  it("removes a worktree the owner ticked in «спросить» when nothing in it would be lost", async () => {
    const path = join(home, "work", "agents", "worktrees", "x");
    await addWorktree(path, "feature/x", false);
    const entry = find((await scan()).items, `wt:${path}`);
    expect(entry.group).toBe("ask");
    expect((await host().clean([request(entry)], { roots: roots(), inUse: [], layout }))[0]!.outcome).toBe("removed");
    expect(await gitIn(repo, "branch", "--list", "feature/x")).toContain("feature/x");
  });

  /** A worktree on a merged branch with the submodule `lib` checked out; `lib` ignores .env. */
  async function withSubmodule(at = "lib") {
    const lib = join(home, "work", "lib");
    mkdirSync(lib, { recursive: true });
    await gitIn(lib, "init", "-q", "-b", "main");
    writeFileSync(join(lib, "x.txt"), "lib\n");
    writeFileSync(join(lib, ".gitignore"), ".env\n");
    await gitIn(lib, "add", "-A");
    await gitIn(lib, "commit", "-q", "-m", "lib");
    await gitIn(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, at);
    await gitIn(repo, "commit", "-q", "-m", "add lib");
    const path = join(home, "work", "agents", "worktrees", "x");
    const head = await addWorktree(path, "feature/x");
    await gitIn(path, "-c", "protocol.file.allow=always", "submodule", "update", "--init", "-q");
    return { lib, path, head, sub: join(path, at) };
  }

  it("removes a worktree whose submodules could lose nothing, with a single --force, and keeps its branch", async () => {
    const { lib, path } = await withSubmodule();
    const entry = find((await scan()).items, `wt:${path}`);
    expect(entry).toMatchObject({ group: "safe", action: { kind: "worktree-submodules", path } });
    expect(entry.reasons.join(" ")).toMatch(/Подмодули \(1\) проверены/);

    const [result] = await host().clean([request(entry)], { roots: roots(), inUse: [], layout });
    expect(result).toMatchObject({ outcome: "removed" });
    expect(existsSync(path)).toBe(false);
    expect(await gitIn(repo, "branch", "--list", "feature/x")).toContain("feature/x");
    expect(readFileSync(join(repo, "lib", "x.txt"), "utf8")).toBe("lib\n");
    expect(readFileSync(join(lib, "x.txt"), "utf8")).toBe("lib\n");
    expect(ranForced()).toEqual([["git", "-C", repo, "worktree", "remove", "--force", path]]);
  });

  it("keeps a worktree whose submodule has a stash", async () => {
    const { path, sub } = await withSubmodule();
    writeFileSync(join(sub, "x.txt"), "changed\n");
    await gitIn(sub, "stash", "-q");
    const entry = find((await scan()).items, `wt:${path}`);
    expect(entry).toMatchObject({ group: "keep", action: null });
    expect(entry.reasons[0]).toMatch(/Подмодуль lib: есть stash/);
  });

  it("keeps a worktree whose submodule has commits no remote has", async () => {
    const { path, sub } = await withSubmodule();
    const recorded = await gitIn(sub, "rev-parse", "HEAD");
    await gitIn(sub, "checkout", "-q", "-b", "local-only");
    writeFileSync(join(sub, "y.txt"), "y\n");
    await gitIn(sub, "add", "-A");
    await gitIn(sub, "commit", "-q", "-m", "local");
    await gitIn(sub, "checkout", "-q", recorded);
    const entry = find((await scan()).items, `wt:${path}`);
    expect(entry).toMatchObject({ group: "keep", action: null });
    expect(entry.reasons[0]).toMatch(/Подмодуль lib: коммитов не на GitHub: 1/);
  });

  it("keeps a worktree whose submodule holds an ignored file of its own", async () => {
    const { path, sub } = await withSubmodule();
    writeFileSync(join(sub, ".env"), "SECRET=1\n");
    const entry = find((await scan()).items, `wt:${path}`);
    expect(entry).toMatchObject({ group: "keep", action: null });
    expect(entry.reasons[0]).toMatch(/Подмодуль lib: --force удалит файлы.*\.env/);
  });

  it("keeps a worktree whose submodule git reports inactive while its checkout still holds a file of its own", async () => {
    const { path, sub } = await withSubmodule();
    writeFileSync(join(sub, ".env"), "SECRET=1\n");
    await gitIn(repo, "submodule", "deinit", "-q", "-f", "lib");
    expect(await gitIn(path, "submodule", "status")).toMatch(/^-/);
    const entry = find((await scan()).items, `wt:${path}`);
    expect(entry).toMatchObject({ group: "keep", action: null });
    expect(entry.reasons[0]).toMatch(/Подмодуль lib: --force удалит файлы.*\.env/);
  });

  it("reads a submodule whose path has a space", async () => {
    const { path, sub } = await withSubmodule("vendor lib");
    mkdirSync(join(path, "vendor"), { recursive: true });
    expect(find((await scan()).items, `wt:${path}`).group).toBe("safe");
    writeFileSync(join(sub, ".env"), "SECRET=1\n");
    expect(find((await scan()).items, `wt:${path}`).reasons[0]).toMatch(/Подмодуль vendor lib: --force удалит файлы.*\.env/);
  });

  it.each<[string, (sub: string) => Promise<unknown>, RegExp]>([
    [
      "a commit only its reflog holds",
      async (sub) => {
        const recorded = await gitIn(sub, "rev-parse", "HEAD");
        writeFileSync(join(sub, "y.txt"), "y\n");
        await gitIn(sub, "add", "-A");
        await gitIn(sub, "commit", "-q", "-m", "left behind");
        await gitIn(sub, "checkout", "-q", recorded.trim());
      },
      /Подмодуль lib: коммитов не на GitHub: 1/,
    ],
    ["a branch no remote has", (sub) => gitIn(sub, "branch", "wip"), /Подмодуль lib: есть только здесь: ветка wip/],
    ["a tag of its own", (sub) => gitIn(sub, "tag", "mine"), /Подмодуль lib: есть только здесь: тег mine/],
    ["a worktree of its own", (sub) => gitIn(sub, "worktree", "add", "-q", "--detach", join(home, "lib-wt")), /Подмодуль lib: у него свои ворктри \(1\)/],
  ])("keeps a worktree whose submodule has %s", async (_, change, reason) => {
    const { path, sub } = await withSubmodule();
    expect(find((await scan()).items, `wt:${path}`).group).toBe("safe");
    await change(sub);
    const entry = find((await scan()).items, `wt:${path}`);
    expect(entry).toMatchObject({ group: "keep", action: null });
    expect(entry.reasons[0]).toMatch(reason);
  });

  it("refuses the forced removal when a submodule got a new file after the scan, and leaves everything", async () => {
    const { path, sub } = await withSubmodule();
    const entry = find((await scan()).items, `wt:${path}`);
    expect(entry.group).toBe("safe");
    writeFileSync(join(sub, "notes.md"), "не потерять\n");
    const [result] = await host().clean([request(entry)], { roots: roots(), inUse: [], layout });
    expect(result!.outcome).toBe("refused");
    expect(readFileSync(join(sub, "notes.md"), "utf8")).toBe("не потерять\n");
    expect(ranForced()).toEqual([]);
  });

  it("refuses a plain removal request for a worktree with submodules", async () => {
    const { path, head } = await withSubmodule();
    const entry = find((await scan()).items, `wt:${path}`);
    const plain: CleanRequest = { ...request(entry), action: { kind: "worktree", repo, path, head } };
    expect((await host().clean([plain], { roots: roots(), inUse: [], layout }))[0]!.outcome).toBe("refused");
    expect(existsSync(path)).toBe(true);
  });

  it("keeps a worktree a process works in", async () => {
    const path = join(home, "work", "agents", "worktrees", "x");
    await addWorktree(path, "feature/x");
    state.cwds = [join(path, "src")];
    const entry = find((await scan()).items, `wt:${path}`);
    expect(entry).toMatchObject({ group: "keep", action: null });
  });

  it("asks instead of guessing when gh does not answer", async () => {
    const path = join(home, "work", "agents", "worktrees", "x");
    await addWorktree(path, "feature/x");
    state.ghDown = true;
    const result = await scan();
    expect(find(result.items, `wt:${path}`).group).toBe("ask");
    expect(result.warnings.join(" ")).toContain("gh не ответил");
  });

  it("waits seven days after the last work", async () => {
    const path = join(home, "work", "agents", "worktrees", "x");
    await addWorktree(path, "feature/x");
    expect(find((await scan(host(0))).items, `wt:${path}`).group).toBe("ask");
  });

  it("never offers a worktree inside a protected folder, and refuses a forged request for it", async () => {
    const path = join(home, ".claude", "worktrees", "evil");
    await addWorktree(path, "feature/evil");
    const entry = find((await scan()).items, `wt:${path}`);
    expect(entry).toMatchObject({ group: "keep", action: null });
    expect(entry.reasons[0]).toMatch(/Защищённая/);

    const head = await gitIn(path, "rev-parse", "HEAD");
    const forged: CleanRequest = { id: entry.id, title: "evil", bytes: 0, fingerprint: `${head}|feature/evil`, group: "safe", action: { kind: "worktree", repo, path, head } };
    const [result] = await host().clean([forged], { roots: roots(), inUse: [], layout });
    expect(result!.outcome).toBe("refused");
    expect(existsSync(path)).toBe(true);
    expect(calls.some((argv) => argv.includes("remove"))).toBe(false);
  });

  it("refuses a forged request for the main checkout", async () => {
    const head = await gitIn(repo, "rev-parse", "HEAD");
    const forged: CleanRequest = { id: `wt:${repo}`, title: "main", bytes: 0, fingerprint: `${head}|main`, group: "safe", action: { kind: "worktree", repo, path: repo, head } };
    const [result] = await host().clean([forged], { roots: roots(), inUse: [], layout });
    expect(result!.outcome).toBe("refused");
    expect(existsSync(join(repo, "README.md"))).toBe(true);
  });

  it("keeps a factory worktree while its run is open", async () => {
    const path = join(home, "side", "fac", "agent_runs", "runs", "TASK-1", "worktrees", "proj");
    await addWorktree(path, "feature/TASK-1");
    writeFileSync(join(home, "side", "fac", "agent_runs", "runs", "TASK-1", "record.json"), JSON.stringify({ status: "in_progress" }));
    expect(find((await scan()).items, `wt:${path}`)).toMatchObject({ group: "keep", title: "TASK-1 · proj" });
  });

  it("prunes records of worktree folders that are already gone", async () => {
    const path = join(home, "work", "agents", "worktrees", "gone");
    await addWorktree(path, "feature/gone");
    rmSync(path, { recursive: true, force: true });
    const entry = find((await scan()).items, `prune:${repo}`);
    expect(entry.group).toBe("safe");
    const [result] = await host().clean([request(entry)], { roots: roots(), inUse: [], layout });
    expect(result!.outcome).toBe("removed");
    expect(await gitIn(repo, "worktree", "list", "--porcelain")).not.toContain("gone");
  });
});

describe("stands in Docker", () => {
  beforeEach(() => {
    state.dockerUp = true;
    const stopped = new Date(Date.now() - 20 * DAY).toISOString();
    state.containers = [
      { id: "c1", name: "task101-pg", status: "exited", finishedAt: stopped, mounts: [{ Type: "volume", Name: "anon1" }, { Type: "volume", Name: "shared-data" }] },
      { id: "c2", name: "task101-redis", status: "exited", finishedAt: stopped, mounts: [{ Type: "volume", Name: "task101_redis" }] },
      { id: "c3", name: "shared_db", status: "exited", finishedAt: stopped, mounts: [{ Type: "volume", Name: "shared_data" }] },
      { id: "c4", name: "task101-manual", status: "exited", finishedAt: stopped, mounts: [] },
    ];
    state.volumes = [
      { Name: "anon1", Size: "300MB", Labels: "com.docker.volume.anonymous=" },
      { Name: "shared-data", Size: "4GB", Labels: "" },
      { Name: "task101_redis", Size: "1.5GB", Labels: "" },
      { Name: "shared_data", Size: "2GB", Labels: "" },
    ];
    writeRun("delivered");
    state.prs = [{ number: 7, state: "MERGED", headRefName: "feature/TASK-101", headRefOid: "f".repeat(40), url: "https://github.com/acme/proj/pull/7" }];
  });

  const writeRun = (status: string, factory = join(home, "side", "fac")) => {
    const run = join(factory, "agent_runs", "runs", "TASK-101");
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, "record.json"), JSON.stringify({ status, prs: { proj: "https://github.com/acme/proj/pull/7" } }));
    writeFileSync(join(run, "stand.json"), JSON.stringify({ task: "TASK-101", containers: { pg: "task101-pg", redis: "task101-redis" } }));
  };

  it("offers the stand of a closed run and removes its containers and own volumes, nothing else", async () => {
    const items = (await scan()).items;
    const stand = find(items, "stand:task101");
    expect(stand).toMatchObject({ group: "safe", bytes: 1_800_000_000, action: { kind: "containers", names: ["task101-pg", "task101-redis"], volumes: ["task101_redis"] } });
    expect(find(items, "ctr:shared_db")).toMatchObject({ group: "ask", action: { volumes: [] } });
    // Its name says task101, but stand.json does not list it.
    expect(find(items, "ctr:task101-manual").group).toBe("ask");

    const [result] = await host().clean([request(stand)], { roots: roots(), inUse: [], layout });
    expect(result!.outcome).toBe("removed");
    const removals = calls.filter((argv) => argv[0] === "docker" && (argv[1] === "rm" || argv[1] === "volume"));
    expect(removals).toEqual([
      ["docker", "rm", "-v", "task101-pg"],
      ["docker", "rm", "-v", "task101-redis"],
      ["docker", "volume", "rm", "task101_redis"],
    ]);
    expect(state.containers.map((c) => c.name)).toEqual(["shared_db", "task101-manual"]);
    expect(state.volumes.map((v) => v.Name)).toContain("shared-data");
    expect(ranForced()).toEqual([]);
  });

  it("finds the run of a factory two levels down at clean time too", async () => {
    rmSync(join(home, "side", "fac"), { recursive: true, force: true });
    writeRun("delivered", join(home, "work", "team", "fac"));
    const stand = find((await scan()).items, "stand:task101");
    expect(stand.group).toBe("safe");
    expect((await host().clean([request(stand)], { roots: roots(), inUse: [], layout }))[0]!.outcome).toBe("removed");
  });

  it("offers volumes a closed stand left behind, and the scan stays valid", async () => {
    state.containers = [];
    state.volumes = [{ Name: "task101_pgdata", Size: "2GB", Labels: "" }];
    const result = await scan();
    expect(scanSchema.safeParse(result).success).toBe(true);
    const stand = find(result.items, "stand:task101");
    expect(stand).toMatchObject({ group: "safe", action: { kind: "containers", names: [], volumes: ["task101_pgdata"] } });
    expect((await host().clean([request(stand)], { roots: roots(), inUse: [], layout }))[0]!.outcome).toBe("removed");
    expect(state.volumes).toEqual([]);
  });

  it("counts nothing when Docker answers only in part", async () => {
    const original = docker;
    const result = await createDiskHost({
      home,
      caseInsensitive: false,
      now: () => Date.now(),
      run: async (argv) => (argv[0] === "docker" && argv[1] === "ps" ? { code: -1, stdout: "", stderr: "timed out" } : argv[0] === "docker" ? original(argv.slice(1)) : { code: 1, stdout: "", stderr: "" }),
    }).scan({ roots: roots(), inUse: [], layout });
    expect(result.items.some((entry) => entry.category === "docker")).toBe(false);
    expect(result.warnings.join(" ")).toContain("Docker ответил не полностью");
  });

  it("asks about the stand of a run still open, even with its PR merged", async () => {
    writeRun("in_progress");
    const stand = find((await scan()).items, "stand:task101");
    expect(stand.group).toBe("ask");
    expect(stand.reasons[0]).toMatch(/ещё открыт/);
  });

  it("refuses a stand that was started again after the scan", async () => {
    const stand = find((await scan()).items, "stand:task101");
    state.containers[0]!.status = "running";
    const [result] = await host().clean([request(stand)], { roots: roots(), inUse: [], layout });
    expect(result).toMatchObject({ outcome: "refused" });
    expect(result!.message).toMatch(/работает/);
    expect(state.containers).toHaveLength(4);
  });

  it("counts only the build cache the prune takes: unused and not used for 7 days", async () => {
    const at = (days: number) => `${new Date(Date.now() + 10 * DAY - days * DAY).toISOString().replace("T", " ").replace("Z", "")}000000 +0000 UTC`;
    state.buildCache = [
      { InUse: "false", LastUsedAt: at(30), Size: "2GB" },
      { InUse: "false", LastUsedAt: at(2), Size: "1GB" },
      { InUse: "true", LastUsedAt: at(30), Size: "4GB" },
    ];
    expect(find((await scan()).items, "docker:builder")).toMatchObject({ group: "safe", bytes: 2_000_000_000 });
  });

  it("shows Docker as not counted when it is stopped", async () => {
    state.dockerUp = false;
    const result = await scan();
    expect(result.items.some((entry) => entry.category === "docker")).toBe(false);
    expect(result.warnings.join(" ")).toContain("Docker не запущен");
  });
});

describe("the transcript archive", () => {
  it("copies nothing and lists nothing while no folder is set", async () => {
    mkdirSync(join(home, ".claude", "projects", "p"), { recursive: true });
    writeFileSync(join(home, ".claude", "projects", "p", "a.jsonl"), "1\n");
    const before = readdirSync(home).sort();
    expect(await host().archive({ archive: "" })).toEqual({ copied: 0, updated: 0, versions: 0, failed: [] });
    expect(readdirSync(home).sort()).toEqual(before);
  });

  it("copies a second account's transcripts to their own folder, and the first account's only once", async () => {
    mkdirSync(join(home, ".claude", "projects", "p"), { recursive: true });
    writeFileSync(join(home, ".claude", "projects", "p", "a.jsonl"), "1\n");
    mkdirSync(join(home, ".claude-second", "projects", "q"), { recursive: true });
    writeFileSync(join(home, ".claude-second", "projects", "q", "b.jsonl"), "2\n");

    expect(await host().archive({ archive: "~/transcripts", second: "~/.claude-second" })).toMatchObject({ copied: 2, failed: [] });
    expect(readFileSync(join(home, "transcripts", "claude", "projects", "p", "a.jsonl"), "utf8")).toBe("1\n");
    expect(readFileSync(join(home, "transcripts", "claude-second", "projects", "q", "b.jsonl"), "utf8")).toBe("2\n");

    rmSync(join(home, "transcripts"), { recursive: true, force: true });
    expect(await host().archive({ archive: "~/transcripts", second: "~/.claude" })).toMatchObject({ copied: 1 });
    expect(existsSync(join(home, "transcripts", "claude-second"))).toBe(false);
    mkdirSync(join(home, ".claude-linked"));
    symlinkSync(join(home, ".claude", "projects"), join(home, ".claude-linked", "projects"));
    expect(await host().archive({ archive: "~/transcripts", second: "~/.claude-linked" })).toMatchObject({ copied: 0, failed: [] });
    expect(existsSync(join(home, "transcripts", "claude-second"))).toBe(false);
  });

  it("copies, follows appends, keeps a rewritten file beside the old copy and never deletes", async () => {
    const source = join(home, ".claude", "projects", "p");
    const target = join(home, "transcripts", "claude", "projects", "p");
    mkdirSync(join(source, "s1", "subagents"), { recursive: true });
    writeFileSync(join(source, "a.jsonl"), '{"n":1}\n');
    writeFileSync(join(source, "s1", "subagents", "agent-1.jsonl"), '{"n":2}\n');

    expect(await host().archive({ archive: "~/transcripts" })).toMatchObject({ copied: 2, updated: 0, versions: 0, failed: [] });
    expect(readFileSync(join(target, "a.jsonl"), "utf8")).toBe('{"n":1}\n');

    appendFileSync(join(source, "a.jsonl"), '{"n":3}\n');
    expect(await host().archive({ archive: "~/transcripts" })).toMatchObject({ copied: 0, updated: 1, versions: 0 });
    expect(readFileSync(join(target, "a.jsonl"), "utf8")).toBe('{"n":1}\n{"n":3}\n');

    writeFileSync(join(source, "a.jsonl"), "{}\n");
    expect(await host().archive({ archive: "~/transcripts" })).toMatchObject({ versions: 1 });
    expect(readFileSync(join(target, "a.jsonl"), "utf8")).toBe('{"n":1}\n{"n":3}\n');

    rmSync(source, { recursive: true, force: true });
    expect(await host().archive({ archive: "~/transcripts" })).toMatchObject({ copied: 0, updated: 0, versions: 0 });
    expect(existsSync(join(target, "s1", "subagents", "agent-1.jsonl"))).toBe(true);
    expect(readdirSync(join(home, "transcripts", ".partial"))).toEqual([]);
  });

  it("keeps the old copy when a grown file differs in the middle, or changed at the same size", async () => {
    const source = join(home, ".claude", "projects", "p");
    const target = join(home, "transcripts", "claude", "projects", "p");
    mkdirSync(source, { recursive: true });
    const body = "x".repeat(200_000);
    writeFileSync(join(source, "a.jsonl"), `${body}\n`);
    await host().archive({ archive: "~/transcripts" });

    writeFileSync(join(source, "a.jsonl"), `${body.slice(0, 100_000)}Y${body.slice(100_001)}\nmore\n`);
    expect(await host().archive({ archive: "~/transcripts" })).toMatchObject({ updated: 0, versions: 1 });
    expect(readFileSync(join(target, "a.jsonl"), "utf8")).toBe(`${body}\n`);

    writeFileSync(join(source, "b.jsonl"), "1234\n");
    await host().archive({ archive: "~/transcripts" });
    writeFileSync(join(source, "b.jsonl"), "abcd\n");
    // Same size: only the time tells it changed, so make sure it differs.
    utimesSync(join(source, "b.jsonl"), new Date(), new Date(Date.now() + 5000));
    expect(await host().archive({ archive: "~/transcripts" })).toMatchObject({ versions: 1 });
    expect(readFileSync(join(target, "b.jsonl"), "utf8")).toBe("1234\n");
    const names = readdirSync(target).sort();
    expect(names.filter((name) => name.startsWith("b.v"))).toHaveLength(1);
  });

  it("grows the newest version of a rewritten file instead of adding one per run", async () => {
    const source = join(home, ".claude", "projects", "p");
    const target = join(home, "transcripts", "claude", "projects", "p");
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "a.jsonl"), "one\ntwo\n");
    await host().archive({ archive: "~/transcripts" });
    writeFileSync(join(source, "a.jsonl"), "1\n");
    expect(await host().archive({ archive: "~/transcripts" })).toMatchObject({ versions: 1 });
    appendFileSync(join(source, "a.jsonl"), "2\n");
    expect(await host().archive({ archive: "~/transcripts" })).toMatchObject({ updated: 1, versions: 0 });
    expect(await host().archive({ archive: "~/transcripts" })).toMatchObject({ copied: 0, updated: 0, versions: 0 });
    const versions = readdirSync(target).filter((name) => name.startsWith("a.v"));
    expect(versions).toHaveLength(1);
    expect(readFileSync(join(target, versions[0]!), "utf8")).toBe("1\n2\n");
    expect(readFileSync(join(target, "a.jsonl"), "utf8")).toBe("one\ntwo\n");
  });
});

describe("parsing", () => {
  it("tells a tool's refusal, which leaves things in place, from other failures", () => {
    expect(explainRefusal("fatal: working trees containing submodules cannot be moved or removed")).toMatch(/^git отказался: внутри подмодули/);
    expect(explainRefusal("error: Timeout (300s) when waiting for lock on `/Users/me/.cache/uv` at `.cache/uv/.lock`, is another uv process running?")).toMatch(/^uv занят/);
    expect(explainRefusal("Error response from daemon: remove task1_pg: volume is in use - [abc]")).toMatch(/^Docker отказался: том используется/);
    expect(explainRefusal("permission denied")).toBeNull();
  });

  it("reads Docker times", () => {
    expect(dockerTime("2026-01-02 03:04:05.678901234 +0000 UTC")).toBe(Date.UTC(2026, 0, 2, 3, 4, 5, 678));
    expect(dockerTime("2 months ago")).toBeNull();
  });
  it("reads Docker sizes", () => {
    expect(dockerBytes("1.5GB")).toBe(1_500_000_000);
    expect(dockerBytes("400B")).toBe(400);
    expect(dockerBytes("70.5MB")).toBe(70_500_000);
    expect(dockerBytes("-1.5e+07B")).toBe(0);
    expect(dockerBytes("N/A")).toBe(0);
  });
  it("reads git worktree list", () => {
    const listed = parseWorktreeList(
      `worktree /r\nHEAD ${"a".repeat(40)}\nbranch refs/heads/main\n\nworktree /r/w\nHEAD ${"b".repeat(40)}\ndetached\nlocked reason\n\nworktree /tmp/x\nHEAD ${"c".repeat(40)}\nbranch refs/heads/x\nprunable gitdir file points to non-existent location\n`,
    );
    expect(listed).toEqual([
      { path: "/r", head: "a".repeat(40), branch: "main", locked: false, prunable: false },
      { path: "/r/w", head: "b".repeat(40), branch: null, locked: true, prunable: false },
      { path: "/tmp/x", head: "c".repeat(40), branch: "x", locked: false, prunable: true },
    ]);
  });
});
