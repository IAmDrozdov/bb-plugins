// The «Диск» card on the machine: reads sizes, git, Docker and gh; cleans only through disk-guard.ts.
import { constants } from "node:fs";
import { copyFile, mkdir, open, readdir, readFile, realpath, rename, stat, unlink, utimes } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import {
  areasOf,
  classify,
  type CacheFact,
  type ContainerFact,
  type DockerFact,
  type FactoryFact,
  type Facts,
  type PrFact,
  type ProtectedFact,
  type StandFact,
  type WorktreeFact,
} from "./disk-classify";
import {
  assertActionScope,
  assertAllowedCommand,
  assertCleanPath,
  assertLinkedWorktree,
  assertRemovableFolder,
  assertWorktreeRemovable,
  commandsFor,
  GuardRefusal,
  runWorktree,
  standOf as standPrefix,
  type GuardContext,
  type SubmoduleCheck,
} from "./disk-guard";
import { archiveFolder, isWorktreeAction, type Action, type CleanResult, type DiskItem, type DiskScan, type Layout } from "./disk-model";

export interface RunResult {
  /** -1 when the program was killed, timed out or printed more than the buffer holds. */
  code: number;
  stdout: string;
  stderr: string;
}
export interface DiskHostDeps {
  home: string;
  caseInsensitive: boolean;
  /** Folders sealed besides the fixed ones, such as CLAUDE_CONFIG_DIR. */
  sealed?: string[];
  now(): number;
  /** Runs a program without a shell; a non-zero exit is a result, not a throw. */
  run(argv: string[], options?: { cwd?: string; timeoutMs?: number }): Promise<RunResult>;
}
export interface ScanInput {
  /** Folders searched for git repositories, such as ~/work. */
  roots: string[];
  /** Folders bb environments use now: a worktree among them is kept. */
  inUse: string[];
  layout: Layout;
}
export interface CleanRequest {
  id: string;
  title: string;
  bytes: number;
  fingerprint: string;
  /** The group the user saw; a fresh read that is less sure refuses the item. */
  group: "safe" | "ask";
  action: Action;
}
const RANK = { safe: 0, ask: 1, keep: 2, protected: 3 } as const;

/** Ignored paths that a build or an install brings back. */
const REBUILDABLE =
  /(?:^|\/)(?:node_modules|\.venv|venv[\w.-]*|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.tox|\.nox|dist|build|out|target|\.next|\.nuxt|\.turbo|\.cache|\.parcel-cache|\.svelte-kit|coverage|htmlcov|\.gradle|\.terraform|[^/]+\.egg-info)(?:\/|$)|(?:\.pyc|\.pyo|\.tsbuildinfo|\.DS_Store|\.log)$/;
const OPERATIONS: [string, string][] = [
  ["MERGE_HEAD", "merge"],
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["BISECT_LOG", "bisect"],
];

const exists = (path: string) => stat(path).then(() => true, () => false);
/** Reads until `buffer` is full or the file ends; the bytes read. */
async function readFull(handle: Awaited<ReturnType<typeof open>>, buffer: Buffer, length: number, position: number): Promise<number> {
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return filled;
}

/** The first `length` bytes of `a` and `b` are equal; false when either is shorter. */
export async function prefixEqual(a: string, b: string, length: number): Promise<boolean> {
  const chunk = 1 << 20;
  const x = await open(a, "r");
  try {
    const y = await open(b, "r");
    try {
      const [bx, by] = [Buffer.alloc(chunk), Buffer.alloc(chunk)];
      for (let position = 0; position < length; position += chunk) {
        const want = Math.min(chunk, length - position);
        const [rx, ry] = await Promise.all([readFull(x, bx, want, position), readFull(y, by, want, position)]);
        if (rx !== want || ry !== want || !bx.subarray(0, want).equals(by.subarray(0, want))) return false;
      }
      return true;
    } finally {
      await y.close();
    }
  } finally {
    await x.close();
  }
}

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as unknown;
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Runs `work` over `list` at most `limit` at a time. */
async function pool<T, R>(list: T[], limit: number, work: (entry: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, list.length) }, async () => {
      while (next < list.length) {
        const index = next++;
        out[index] = await work(list[index] as T);
      }
    }),
  );
  return out;
}

/** Docker's sizes are decimal: «1.149GB», «394B», «-8.6e+07B». */
export function dockerBytes(text: unknown): number {
  const match = typeof text === "string" ? /^(-?[\d.]+(?:e[+-]?\d+)?)\s*([kKMGT]?B)$/.exec(text.trim()) : null;
  if (!match) return 0;
  const unit = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[match[2] as string] ?? 0;
  return Math.max(0, Math.round(Number(match[1]) * unit));
}

/** Docker's «2026-01-02 03:04:05.678901234 +0000 UTC»; null when it is something else. */
export function dockerTime(text: unknown): number | null {
  const match = typeof text === "string" ? /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(\.\d+)? \+0000 UTC$/.exec(text.trim()) : null;
  if (!match) return null;
  const time = Date.parse(`${match[1]}T${match[2]}${(match[3] ?? "").slice(0, 4)}Z`);
  return Number.isFinite(time) ? time : null;
}

interface Listed {
  path: string;
  head: string | null;
  branch: string | null;
  locked: boolean;
  prunable: boolean;
}
/** `git worktree list --porcelain`, the main checkout first. */
export function parseWorktreeList(text: string): Listed[] {
  const out: Listed[] = [];
  for (const block of text.split(/\n\n+/)) {
    const lines = block.split("\n").filter(Boolean);
    const path = lines.find((line) => line.startsWith("worktree "))?.slice(9);
    if (path === undefined) continue;
    const head = lines.find((line) => line.startsWith("HEAD "))?.slice(5) ?? null;
    const branch = lines.find((line) => line.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? null;
    out.push({
      path,
      head: head && /^[0-9a-f]{40}$/.test(head) ? head : null,
      branch,
      locked: lines.some((line) => line === "locked" || line.startsWith("locked ")),
      prunable: lines.some((line) => line === "prunable" || line.startsWith("prunable ")),
    });
  }
  return out;
}

/** Tools that refuse before they touch anything, in Russian; null for any other failure. */
const REFUSALS: [RegExp, string][] = [
  [/working trees containing submodules cannot be moved or removed/, "git отказался: внутри подмодули. Ворктри не тронута"],
  [/contains modified or untracked files/, "git отказался: в ворктри появились изменения. Ворктри не тронута"],
  [/is (?:locked|a main working tree)/, "git отказался: ворктри заблокирована. Не тронута"],
  [/waiting for lock on .*uv|uv process running/i, "uv занят: работает другой процесс uv, например стенд. Кэш не тронут"],
  [/volume is in use/, "Docker отказался: том используется. Не тронут"],
  [/cannot remove (?:a )?running container|stop the container before/i, "Docker отказался: контейнер запущен. Не тронут"],
  [/No such (?:container|volume|image)/i, "Docker этого уже не знает: удалено раньше"],
];
export function explainRefusal(message: string): string | null {
  for (const [pattern, text] of REFUSALS) if (pattern.test(message)) return `${text} (${message.slice(0, 160)})`;
  return null;
}

export function createDiskHost(deps: DiskHostDeps) {
  const { home } = deps;
  const guard: Omit<GuardContext, "layout"> = { home, caseInsensitive: deps.caseInsensitive, sealed: deps.sealed ?? [] };
  const run = (argv: string[], timeoutMs = 60_000, cwd?: string) => deps.run(argv, { timeoutMs, cwd });
  const git = (cwd: string, ...args: string[]) => run(["git", "--no-optional-locks", "-C", cwd, ...args]);
  const inside = (path: string, folder: string) => {
    const [a, b] = deps.caseInsensitive ? [path.toLowerCase(), folder.toLowerCase()] : [path, folder];
    return a === b || a.startsWith(b + "/");
  };

  async function du(path: string): Promise<number> {
    const result = await run(["du", "-sk", path], 15 * 60_000);
    const kb = Number(result.stdout.trim().split(/\s+/)[0]);
    return Number.isFinite(kb) ? kb * 1024 : 0;
  }

  /** Main checkouts under the roots that have linked worktrees (`.git/worktrees`). */
  async function findRepos({ roots, layout }: ScanInput): Promise<string[]> {
    const found: string[] = [];
    const walk = async (dir: string, depth: number) => {
      if (await exists(join(dir, ".git", "worktrees"))) found.push(dir);
      if (depth === 0) return;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries)
        if (entry.isDirectory() && !entry.name.startsWith(".") && !["node_modules", layout.runsFolder, "Library"].includes(entry.name))
          await walk(join(dir, entry.name), depth - 1);
    };
    for (const root of roots) await walk(root, 3);
    return [...new Set(found)];
  }

  async function githubRepo(repo: string): Promise<string | null> {
    const url = (await git(repo, "remote", "get-url", "origin")).stdout.trim();
    return /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url)?.[1] ?? null;
  }

  /** PRs of a GitHub repository by head branch and by number; null when gh could not answer. */
  async function pullRequests(repo: string) {
    const result = await run(
      ["gh", "pr", "list", "--repo", repo, "--state", "all", "--limit", "1000", "--json", "number,state,headRefName,headRefOid,url"],
      120_000,
    );
    if (result.code !== 0) return null;
    try {
      const rows = JSON.parse(result.stdout) as { number: number; state: PrFact["state"]; headRefName: string; headRefOid: string; url: string }[];
      const byBranch = new Map<string, PrFact[]>();
      const byNumber = new Map<number, PrFact>();
      for (const row of rows) {
        const pr: PrFact = { number: row.number, url: row.url, state: row.state, headOid: row.headRefOid };
        byBranch.set(row.headRefName, [...(byBranch.get(row.headRefName) ?? []), pr]);
        byNumber.set(row.number, pr);
      }
      return { byBranch, byNumber };
    } catch {
      return null;
    }
  }
  type PrIndex = NonNullable<Awaited<ReturnType<typeof pullRequests>>>;
  function prsFetcher() {
    const cache = new Map<string, Promise<PrIndex | null>>();
    return (repo: string) => {
      let entry = cache.get(repo);
      if (entry === undefined) cache.set(repo, (entry = pullRequests(repo)));
      return entry;
    };
  }

  async function factoryOf(path: string, layout: Layout): Promise<FactoryFact | null> {
    const match = runWorktree(layout).exec(path);
    if (!match) return null;
    const [, root, kind, key] = match as unknown as [string, string, string, string];
    const record = await readJson(join(root, layout.runsFolder, kind, key, kind === "runs" ? "record.json" : "review_record.json"));
    return { root, key, status: typeof record?.status === "string" ? record.status : null };
  }

  /** Working folders of every process: a worktree one of them sits in is kept. Null when lsof failed. */
  async function processCwds(): Promise<string[] | null> {
    const result = await run(["lsof", "-a", "-d", "cwd", "-F", "n", "-w"], 60_000);
    // A partial list would miss a process: anything but a clean exit counts as unknown.
    if (result.code !== 0) return null;
    return result.stdout.split("\n").filter((line) => line.startsWith("n/")).map((line) => line.slice(1));
  }

  /** Null when git did not finish: then nothing says what the folder would take along. */
  async function ignoredUnique(repo: string, path: string): Promise<string[] | null> {
    const result = await git(path, "status", "--porcelain=v1", "--ignored=matching", "--untracked-files=normal");
    if (result.code !== 0) return null;
    const unique: string[] = [];
    for (const line of result.stdout.split("\n")) {
      if (!line.startsWith("!! ")) continue;
      const file = line.slice(3).replace(/^"|"$/g, "");
      if (REBUILDABLE.test(file)) continue;
      if (!file.endsWith("/") && (await sameBytes(join(path, file), join(repo, file)))) continue;
      unique.push(file);
    }
    return unique;
  }

  async function populatedSubmodules(path: string): Promise<boolean> {
    if (!(await exists(join(path, ".gitmodules")))) return false;
    const listed = await run(["git", "config", "--file", join(path, ".gitmodules"), "--get-regexp", "^submodule\\..*\\.path$"]);
    // Unreadable .gitmodules: assume they are there, which only keeps the worktree.
    if (listed.code !== 0) return listed.code === 1 ? false : true;
    for (const line of listed.stdout.split("\n")) {
      const sub = line.split(" ").slice(1).join(" ").trim();
      if (sub && (await exists(join(path, sub, ".git")))) return true;
    }
    return false;
  }

  /** What one submodule repository holds that nothing else may: by its git dir; `main` is the main checkout's copy. */
  async function moduleFacts(gitDir: string, main: string | null): Promise<Omit<SubmoduleCheck, "name" | "dirty" | "ignoredUnique">> {
    const at = ["git", "--no-optional-locks", "--git-dir", gitDir];
    const refs = "--format=%(refname) %(objectname)";
    const [head, stash, unpushed, own, remotes, mainTags, worktrees] = await Promise.all([
      run([...at, "rev-parse", "HEAD"]),
      run([...at, "rev-parse", "-q", "--verify", "refs/stash"]),
      // Reflogs too: a commit a reset or an amend left behind exists nowhere else.
      run([...at, "rev-list", "--count", "--all", "--reflog", "--not", "--remotes"]),
      run([...at, "for-each-ref", refs, "refs/heads", "refs/tags"]),
      run([...at, "for-each-ref", "--format=%(refname:lstrip=3)", "refs/remotes"]),
      main === null ? Promise.resolve(null) : run(["git", "--no-optional-locks", "--git-dir", main, "for-each-ref", refs, "refs/tags"]),
      readdir(join(gitDir, "worktrees")).then(
        (names) => names.length,
        (error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? 0 : -1),
      ),
    ]);
    let operation: string | null = null;
    for (const [file, name] of OPERATIONS) if (await exists(join(gitDir, file))) operation ??= name;
    let localRefs: string[] | null = null;
    if (own.code === 0 && remotes.code === 0) {
      const tracked = new Set(remotes.stdout.split("\n").filter(Boolean));
      // A main checkout without this module keeps no tags: then every tag counts as local.
      const kept = new Set(mainTags?.code === 0 ? mainTags.stdout.split("\n").filter(Boolean) : []);
      localRefs = [];
      for (const line of own.stdout.split("\n").filter(Boolean)) {
        const ref = line.split(" ")[0] ?? line;
        const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;
        if (branch !== null ? tracked.has(branch) : kept.has(line)) continue;
        localRefs.push(branch !== null ? `ветка ${branch}` : `тег ${ref.slice("refs/tags/".length)}`);
      }
    }
    const count = Number(unpushed.stdout.trim());
    return {
      head: head.code === 0 && /^[0-9a-f]{40,64}$/.test(head.stdout.trim()) ? head.stdout.trim() : null,
      stashes: stash.code === 0 ? 1 : stash.code === 1 ? 0 : -1,
      unpushed: unpushed.code === 0 && unpushed.stdout.trim() !== "" && Number.isInteger(count) ? count : -1,
      operation,
      localRefs,
      worktrees,
    };
  }

  /** Git dirs under `dir` (a worktree's modules/), nested ones included. */
  async function gitDirsUnder(dir: string): Promise<string[]> {
    const found: string[] = [];
    const walk = async (folder: string, depth: number) => {
      if (depth > 8) return;
      for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
        if (!entry.isDirectory()) continue;
        const child = join(folder, entry.name);
        if ((await exists(join(child, "HEAD"))) && (await exists(join(child, "objects")))) {
          found.push(child);
          await walk(join(child, "modules"), depth + 1);
        } else await walk(child, depth + 1);
      }
    };
    await walk(dir, 0);
    return found;
  }

  /**
   * Every submodule repository `git worktree remove --force` would delete: the checked-out ones,
   * with their files, and those left only in the git dir's modules/. Null when git could not list them.
   */
  async function submoduleChecks(repo: string, path: string, gitDir: string): Promise<SubmoduleCheck[] | null> {
    const [listed, commonDir, realGitDir] = await Promise.all([
      git(path, "submodule", "status", "--recursive"),
      git(path, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      realpath(gitDir).catch(() => null),
    ]);
    if (listed.code !== 0 || commonDir.code !== 0 || realGitDir === null) return null;
    const common = await realpath(commonDir.stdout.trim()).catch(() => commonDir.stdout.trim());
    // The main checkout's copy of a module sits at the same place under the common git dir.
    const mainOf = (moduleDir: string) =>
      moduleDir !== realGitDir && inside(moduleDir, realGitDir) ? join(common, relative(realGitDir, moduleDir)) : null;
    const checks: SubmoduleCheck[] = [];
    const seen = new Set<string>();
    /** A checked-out submodule: its files as well as its repository. False when it cannot be read as one. */
    const checkout = async (name: string, dir: string, moved: boolean): Promise<boolean> => {
      const [own, top, realDir] = await Promise.all([
        git(dir, "rev-parse", "--absolute-git-dir"),
        git(dir, "rev-parse", "--show-toplevel"),
        realpath(dir).catch(() => null),
      ]);
      if (own.code !== 0 || top.code !== 0 || realDir === null) return false;
      // A misread path can land in the parent repository: the folder must be the submodule's own top.
      if ((await realpath(top.stdout.trim()).catch(() => null)) !== realDir) return false;
      const subGitDir = await realpath(own.stdout.trim()).catch(() => own.stdout.trim());
      if (subGitDir === realGitDir) return false;
      seen.add(subGitDir);
      const [status, ignored, facts] = await Promise.all([
        git(dir, "status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"),
        ignoredUnique(join(repo, name), dir),
        moduleFacts(subGitDir, mainOf(subGitDir)),
      ]);
      const lines = status.code === 0 ? status.stdout.split("\n").filter(Boolean).length : -1;
      checks.push({ name, dirty: moved ? Math.max(1, lines) : lines, ignoredUnique: ignored, ...facts });
      return true;
    };
    for (const line of listed.stdout.split("\n")) {
      if (line.trim() === "") continue;
      // «<state><sha> <path>», then « (<describe>)» for a checked-out one; the path may hold spaces.
      const match = /^([ +\-U])[0-9a-f]{40,64} (.+?)(?: \([^()]*\))?$/.exec(line);
      if (!match) return null;
      const [, state, name] = match as unknown as [string, string, string];
      const dir = join(path, name);
      // «-» means "not active in the shared config", yet the folder can still hold a checkout.
      if (state === "-" && !(await exists(join(dir, ".git")))) continue;
      // «+» or «U»: its HEAD is not the commit the worktree records, or it has conflicts.
      if (!(await checkout(name, dir, state === "+" || state === "U"))) return null;
    }
    // --force deletes every repository under modules/, listed or not, with whatever checkout it has.
    for (const dir of await gitDirsUnder(join(gitDir, "modules"))) {
      const real = await realpath(dir).catch(() => dir);
      if (seen.has(real)) continue;
      const tree = await run(["git", "--no-optional-locks", "--git-dir", real, "config", "--get", "core.worktree"]);
      if (tree.code !== 0 && tree.code !== 1) return null;
      const target = tree.code === 0 ? resolve(dir, tree.stdout.trim()) : null;
      if (target !== null && (await exists(join(target, ".git")))) {
        if (!inside(target, path) || !(await checkout(relative(path, target), target, false))) return null;
        continue;
      }
      checks.push({ name: dir.slice(gitDir.length + 1), dirty: 0, ignoredUnique: [], ...(await moduleFacts(real, mainOf(real))) });
    }
    return checks;
  }

  async function sameBytes(a: string, b: string): Promise<boolean> {
    try {
      const [x, y] = await Promise.all([stat(a), stat(b)]);
      return x.isFile() && y.isFile() && x.size === y.size && (await prefixEqual(a, b, x.size));
    } catch {
      return false;
    }
  }

  async function worktreeFact(
    repo: string,
    entry: Listed,
    extra: { sizes: boolean; prs: PrIndex | null; prsKnown: boolean; cwds: string[] | null; inUse: string[]; layout: Layout },
  ): Promise<WorktreeFact> {
    const base: WorktreeFact = {
      repo,
      path: entry.path,
      exists: !entry.prunable && (await exists(entry.path)),
      bytes: 0,
      head: entry.head,
      branch: entry.branch,
      locked: entry.locked,
      dirty: -1,
      operation: null,
      submodules: false,
      submoduleChecks: [],
      remoteContains: [],
      pr: null,
      prKnown: extra.prsKnown,
      ignoredUnique: [],
      lastActivity: deps.now(),
      processes: 0,
      inBbEnvironment: extra.inUse.some((used) => inside(used, entry.path) || inside(entry.path, used)),
      factory: await factoryOf(entry.path, extra.layout),
    };
    if (!base.exists) return base;
    const [status, remote, gitDir, committed, bytes, unique] = await Promise.all([
      git(entry.path, "status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"),
      git(entry.path, "branch", "-r", "--contains", "HEAD", "--format=%(refname:short)"),
      git(entry.path, "rev-parse", "--absolute-git-dir"),
      git(entry.path, "log", "-1", "--format=%ct"),
      extra.sizes ? du(entry.path) : Promise.resolve(0),
      ignoredUnique(repo, entry.path),
    ]);
    base.dirty = status.code === 0 ? status.stdout.split("\n").filter(Boolean).length : -1;
    base.remoteContains = remote.code === 0 ? remote.stdout.split("\n").map((line) => line.trim()).filter((ref) => ref && !ref.endsWith("/HEAD")) : [];
    base.bytes = bytes;
    base.ignoredUnique = unique;
    const dir = gitDir.stdout.trim();
    const times = [Number(committed.stdout.trim()) * 1000];
    if (gitDir.code === 0 && dir.startsWith("/")) {
      for (const [file, name] of OPERATIONS) if (await exists(join(dir, file))) base.operation ??= name;
      // git's own test: a modules folder in the worktree's git dir, or a checked-out submodule.
      base.submodules = (await exists(join(dir, "modules"))) || (await populatedSubmodules(entry.path));
      if (base.submodules) base.submoduleChecks = await submoduleChecks(repo, entry.path, dir);
      for (const file of ["index", "HEAD", "logs/HEAD"]) {
        const info = await stat(join(dir, file)).catch(() => null);
        if (info) times.push(info.mtimeMs);
      }
    }
    base.lastActivity = Math.max(...times.filter(Number.isFinite), 0);
    base.processes = extra.cwds === null ? -1 : extra.cwds.filter((cwd) => inside(cwd, entry.path)).length;
    if (entry.branch !== null && extra.prs !== null) {
      const prs = extra.prs.byBranch.get(entry.branch) ?? [];
      base.pr = prs.find((pr) => pr.state === "MERGED" && pr.headOid === entry.head) ?? [...prs].sort((a, b) => b.number - a.number)[0] ?? null;
    }
    return base;
  }

  async function worktreeFacts(repos: string[], options: { sizes: boolean; only?: string; inUse: string[]; layout: Layout; prs: ReturnType<typeof prsFetcher> }) {
    const cwds = await processCwds();
    const facts: WorktreeFact[] = [];
    const prunable = new Map<string, string[]>();
    const warnings: string[] = [];
    if (cwds === null) warnings.push("lsof не ответил: ворктри оставлены, пока не видно, работают ли в них процессы");
    for (const repo of repos) {
      const list = await git(repo, "worktree", "list", "--porcelain");
      if (list.code !== 0) {
        warnings.push(`git не прочитал ворктри ${repo}`);
        continue;
      }
      const linked = parseWorktreeList(list.stdout).slice(1).filter((entry) => options.only === undefined || entry.path === options.only);
      const stale = linked.filter((entry) => entry.prunable).map((entry) => entry.path);
      if (stale.length > 0) prunable.set(repo, stale);
      const github = await githubRepo(repo);
      const index = github === null ? null : await options.prs(github);
      if (github !== null && index === null) warnings.push(`gh не ответил для ${github}: PR не проверены`);
      facts.push(
        ...(await pool(linked, 4, (entry) =>
          worktreeFact(repo, entry, { sizes: options.sizes, prs: index, prsKnown: index !== null, cwds, inUse: options.inUse, layout: options.layout }),
        )),
      );
    }
    return { facts, prunable, warnings };
  }

  /** Folders with `<runsFolder>/runs` under the roots, as deep as repositories are searched; the scan and the re-check see the same. */
  async function factoryRoots({ roots, layout }: ScanInput): Promise<string[]> {
    const found = new Set<string>();
    const walk = async (dir: string, depth: number) => {
      if (await exists(join(dir, layout.runsFolder, "runs"))) found.add(dir);
      if (depth === 0) return;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries)
        if (entry.isDirectory() && !entry.name.startsWith(".") && !["node_modules", layout.runsFolder, "Library"].includes(entry.name))
          await walk(join(dir, entry.name), depth - 1);
    };
    for (const root of roots) await walk(root, 3);
    return [...found];
  }

  async function dockerFacts(factories: string[], layout: Layout, prs: ReturnType<typeof prsFetcher>): Promise<{ docker: DockerFact; warnings: string[] }> {
    const empty: DockerFact = { available: false, stands: [], others: [], orphanVolumes: [], images: [], buildCache: 0 };
    const info = await run(["docker", "info", "--format", "{{.ServerVersion}}"], 30_000);
    if (info.code !== 0) return { docker: empty, warnings: ["Docker не запущен: его часть не посчитана и не чистится"] };
    const df = await run(["docker", "system", "df", "-v", "--format", "{{json .}}"], 5 * 60_000);
    const ids = await run(["docker", "ps", "-aq", "--no-trunc"], 30_000);
    // Without the full container list every volume would look unused.
    if (df.code !== 0 || ids.code !== 0) return { docker: empty, warnings: ["Docker ответил не полностью: его часть не посчитана и не чистится"] };
    let summary: { Images?: Record<string, string>[]; Volumes?: Record<string, string>[]; BuildCache?: Record<string, string>[] } = {};
    try {
      summary = JSON.parse(df.stdout);
    } catch {
      return { docker: empty, warnings: ["Docker не отдал сводку по диску (docker system df)"] };
    }
    const idList = ids.stdout.split("\n").filter(Boolean);
    let inspected: { Name: string; State?: { Status?: string; FinishedAt?: string }; Mounts?: { Type: string; Name?: string }[] }[] = [];
    if (idList.length > 0) {
      const result = await run(["docker", "inspect", ...idList], 60_000);
      if (result.code !== 0) return { docker: empty, warnings: ["docker inspect не ответил: контейнеры не посчитаны"] };
      try {
        inspected = JSON.parse(result.stdout);
      } catch {
        return { docker: empty, warnings: ["docker inspect не ответил: контейнеры не посчитаны"] };
      }
    }
    const volumes = new Map((summary.Volumes ?? []).map((volume) => [volume.Name ?? "", { bytes: dockerBytes(volume.Size), anonymous: (volume.Labels ?? "").includes("com.docker.volume.anonymous") }]));
    const counted = new Set<string>();
    const prefixOf = (name: string) => standPrefix(name, layout);
    type Raw = ContainerFact & { prefix: string | null; anonymousBytes: number; named: { name: string; bytes: number }[] };
    const raw: Raw[] = inspected.map((row) => {
      const name = row.Name.replace(/^\//, "");
      const mounts = (row.Mounts ?? []).filter((mount) => mount.Type === "volume" && mount.Name);
      let anonymousBytes = 0;
      const named: { name: string; bytes: number }[] = [];
      for (const mount of mounts) {
        const volume = volumes.get(mount.Name!);
        const bytes = counted.has(mount.Name!) ? 0 : (volume?.bytes ?? 0);
        counted.add(mount.Name!);
        if (volume?.anonymous === false) named.push({ name: mount.Name!, bytes });
        else anonymousBytes += bytes;
      }
      const finished = Date.parse(row.State?.FinishedAt ?? "");
      return {
        name,
        state: row.State?.Status ?? "unknown",
        // A container that never ran says 0001-01-01.
        finishedAt: Number.isFinite(finished) && finished > 0 ? finished : null,
        namedVolumes: [],
        bytes: 0,
        prefix: prefixOf(name),
        anonymousBytes,
        named,
      };
    });
    /** As a stand member it takes its stand's named volumes along; otherwise only anonymous ones go. */
    const asMember = (c: Raw, stand: string): ContainerFact => {
      const own = c.named.filter((volume) => prefixOf(volume.name) === stand);
      return { name: c.name, state: c.state, finishedAt: c.finishedAt, namedVolumes: own.map((v) => v.name), bytes: c.anonymousBytes + own.reduce((sum, v) => sum + v.bytes, 0) };
    };
    const asOther = (c: Raw): ContainerFact => ({ name: c.name, state: c.state, finishedAt: c.finishedAt, namedVolumes: c.named.map((v) => v.name), bytes: c.anonymousBytes });
    const mounted = new Set(inspected.flatMap((row) => (row.Mounts ?? []).map((mount) => mount.Name ?? "")));
    const loose = [...volumes].filter(([name]) => !mounted.has(name)).map(([name, { bytes }]) => ({ name, bytes }));

    const stands = new Map<string, StandFact>();
    const standOf = (prefix: string) => {
      let stand = stands.get(prefix);
      if (stand === undefined) stands.set(prefix, (stand = { key: prefix, containers: [], looseVolumes: [], run: null }));
      return stand;
    };
    const members = new Map<string, Raw[]>();
    for (const container of raw) if (container.prefix) members.set(container.prefix, [...(members.get(container.prefix) ?? []), container]);
    for (const prefix of members.keys()) standOf(prefix);
    const others: ContainerFact[] = raw.filter((c) => c.prefix === null).map(asOther);
    const orphanVolumes: { name: string; bytes: number }[] = [];
    for (const volume of loose) {
      const prefix = prefixOf(volume.name);
      if (prefix) standOf(prefix).looseVolumes.push(volume);
      else orphanVolumes.push(volume);
    }
    const warnings: string[] = [];
    for (const stand of stands.values()) {
      const [, letters, digits] = /^([a-z]+)(\d+)$/.exec(stand.key) ?? [];
      const runKey = `${letters?.toUpperCase()}-${digits}`;
      for (const root of factories) {
        const record = await readJson(join(root, layout.runsFolder, "runs", runKey, "record.json"));
        if (record === null) continue;
        const standJson = await readJson(join(root, layout.runsFolder, "runs", runKey, "stand.json"));
        const named = new Set(
          Object.values((standJson?.containers ?? {}) as Record<string, unknown>).filter((value): value is string => typeof value === "string"),
        );
        const urls = Object.values((record.prs ?? {}) as Record<string, unknown>).flat().filter((url): url is string => typeof url === "string");
        const states = await Promise.all(
          urls.map(async (url) => {
            const match = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
            const index = match ? await prs(match[1]!) : null;
            return { url, state: index?.byNumber.get(Number(match?.[2]))?.state ?? null };
          }),
        );
        // Only the containers its stand.json names belong to the stand; others with the prefix are listed apart.
        const mine = members.get(stand.key) ?? [];
        const listed = named.size > 0;
        if (listed) {
          for (const c of mine) if (!named.has(c.name)) others.push(asOther(c));
          members.set(stand.key, mine.filter((c) => named.has(c.name)));
        }
        stand.run = { root, key: runKey, status: typeof record.status === "string" ? record.status : null, prs: states, listed };
        break;
      }
      stand.containers = (members.get(stand.key) ?? []).map((c) => asMember(c, stand.key));
    }
    const images = (summary.Images ?? [])
      .filter((image) => /^sha256:[0-9a-f]{64}$/.test(image.ID ?? ""))
      .map((image) => ({
        id: image.ID!,
        tags: image.Repository && image.Repository !== "<none>" ? [`${image.Repository}:${image.Tag}`] : [],
        bytes: dockerBytes(image.UniqueSize) || dockerBytes(image.Size),
        containers: Number(image.Containers) || 0,
      }));
    // What `docker builder prune -a --filter until=168h` takes: unused layers not used for 7 days.
    const weekAgo = deps.now() - 7 * 86_400_000;
    const buildCache = (summary.BuildCache ?? [])
      .filter((entry) => entry.InUse !== "true" && (dockerTime(entry.LastUsedAt) ?? dockerTime(entry.CreatedAt) ?? Infinity) < weekAgo)
      .reduce((sum, entry) => sum + dockerBytes(entry.Size), 0);
    return {
      docker: { available: true, stands: [...stands.values()].filter((stand) => stand.containers.length + stand.looseVolumes.length > 0), others, orphanVolumes, images, buildCache },
      warnings,
    };
  }

  const CACHES: { id: CacheFact["id"]; bin: string | null; ask: string[] | null; fallback: string }[] = [
    { id: "uv", bin: "uv", ask: ["uv", "cache", "dir"], fallback: ".cache/uv" },
    { id: "npm", bin: "npm", ask: null, fallback: ".npm/_cacache" },
    { id: "pnpm", bin: "pnpm", ask: ["pnpm", "store", "path"], fallback: "Library/pnpm/store" },
    { id: "yarn", bin: "yarn", ask: ["yarn", "cache", "dir"], fallback: "Library/Caches/Yarn" },
    { id: "pip", bin: "python3", ask: ["python3", "-m", "pip", "cache", "dir"], fallback: "Library/Caches/pip" },
    { id: "go", bin: "go", ask: ["go", "env", "GOCACHE"], fallback: "Library/Caches/go-build" },
    { id: "brew", bin: "brew", ask: ["brew", "--cache"], fallback: "Library/Caches/Homebrew" },
    { id: "playwright", bin: null, ask: null, fallback: "Library/Caches/ms-playwright" },
    { id: "puppeteer", bin: null, ask: null, fallback: ".cache/puppeteer" },
    { id: "huggingface", bin: null, ask: null, fallback: ".cache/huggingface" },
    { id: "grype", bin: null, ask: null, fallback: "Library/Caches/grype" },
  ];
  /** Running processes named `name`, such as `uv run` of a stand; -1 when ps failed. */
  async function processCount(name: string): Promise<number> {
    const result = await run(["ps", "-Ao", "comm="], 30_000);
    if (result.code !== 0) return -1;
    return result.stdout.split("\n").filter((line) => line.trim().split("/").pop() === name).length;
  }

  async function cacheFacts(sizes: boolean, only?: CacheFact["id"]): Promise<CacheFact[]> {
    return pool(
      CACHES.filter((cache) => only === undefined || cache.id === only),
      4,
      async (cache) => {
        const available = cache.bin !== null && (await run(["/usr/bin/which", cache.bin], 10_000)).code === 0;
        let path = join(home, cache.fallback);
        if (available && cache.ask !== null) {
          const answer = (await run(cache.ask, 30_000)).stdout.trim().split("\n").pop() ?? "";
          if (answer.startsWith("/")) path = answer;
        }
        const bytes = sizes && (await exists(path)) ? await du(path) : (await exists(path)) ? 1 : 0;
        // uv holds a lock on its cache while `uv run` lives; `uv cache clean` would wait for it.
        if (cache.id === "uv" && available) {
          const busy = await processCount("uv");
          return { id: cache.id, path, bytes, available, busy: busy < 0 ? 1 : busy };
        }
        return { id: cache.id, path, bytes, available };
      },
    );
  }

  async function protectedFacts(archive: string | null): Promise<ProtectedFact[]> {
    const claude = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude");
    const list: { id: string; title: string; paths: string[] }[] = [
      { id: "claude", title: "Сессии Claude Code", paths: [join(claude, "projects")] },
      { id: "codex", title: "Сессии Codex", paths: [join(home, ".codex", "sessions"), join(home, ".codex", "archived_sessions")] },
      { id: "cursor", title: "Чаты Cursor", paths: [join(home, "Library", "Application Support", "Cursor", "User", "globalStorage")] },
      { id: "bb", title: "bb: треды и база", paths: [join(home, ".bb", "thread-storage"), join(home, ".bb", "bb.db")] },
      ...(archive === null ? [] : [{ id: "archive", title: "Архив транскриптов", paths: [archive] }]),
    ];
    return pool(list, 3, async (entry) => {
      let bytes = 0;
      for (const path of entry.paths) if (await exists(path)) bytes += await du(path);
      return { id: entry.id, title: entry.title, path: entry.paths[0]!, bytes };
    });
  }

  async function diskSpace(): Promise<DiskScan["disk"]> {
    const result = await run(["df", "-k", home], 30_000);
    const fields = result.stdout.trim().split("\n").pop()?.trim().split(/\s+/) ?? [];
    const [total, used, free] = [fields[1], fields[2], fields[3]].map((field) => Number(field) * 1024);
    return total && used !== undefined && free !== undefined && [total, used, free].every(Number.isFinite) ? { total, used, free } : null;
  }

  /** A worktree the guard would refuse is shown as kept, with the guard's reason, never as removable. */
  async function guardItems(items: DiskItem[], layout: Layout, mains: string[]): Promise<DiskItem[]> {
    return Promise.all(
      items.map(async (entry) => {
        if (!isWorktreeAction(entry.action)) return entry;
        try {
          assertRemovableFolder(entry.action.path, await realpath(entry.action.path), { ...guard, layout }, mains);
          return entry;
        } catch (error) {
          const reason = error instanceof GuardRefusal ? error.message : `Путь не проверить: ${String(error)}`;
          return { ...entry, group: "keep" as const, action: null, reasons: [reason, ...entry.reasons] };
        }
      }),
    );
  }

  /** `~/work` → `/Users/me/work`; anything not absolute after that is dropped. */
  const expand = (input: ScanInput): ScanInput => ({
    ...input,
    roots: input.roots
      .map((root) => (root === "~" ? home : root.startsWith("~/") ? home + root.slice(1) : root))
      .filter((root) => root.startsWith("/")),
  });

  async function scan(raw: ScanInput): Promise<DiskScan> {
    const input = expand(raw);
    const prs = prsFetcher();
    const { layout } = input;
    const repos = await findRepos(input);
    const worktrees = await worktreeFacts(repos, { sizes: true, inUse: input.inUse, layout, prs });
    const factories = await factoryRoots(input);
    const [docker, caches, protectedList, disk] = await Promise.all([dockerFacts(factories, layout, prs), cacheFacts(true), protectedFacts(archiveFolder(layout, home)), diskSpace()]);
    const facts: Facts = { worktrees: worktrees.facts, docker: docker.docker, caches, protected: protectedList };
    const items = await guardItems(classify(facts, worktrees.prunable, deps.now(), home, layout), layout, repos);
    const titles = new Map(protectedList.map((fact) => [`protected:${fact.id}`, fact.title]));
    return { scannedAt: deps.now(), disk, items, areas: areasOf(items, titles, layout), warnings: [...worktrees.warnings, ...docker.warnings] };
  }

  /** The item as a fresh read sees it now, with the worktree's facts; item null when it is gone. */
  async function recheck(request: CleanRequest, input: ScanInput, mains: string[]): Promise<{ item: DiskItem | null; worktree: WorktreeFact | null }> {
    const action = request.action;
    const { layout } = input;
    const prs = prsFetcher();
    const now = deps.now();
    const empty: Facts = { worktrees: [], docker: { available: false, stands: [], others: [], orphanVolumes: [], images: [], buildCache: 0 }, caches: [], protected: [] };
    let facts = empty;
    let prunable = new Map<string, string[]>();
    if (isWorktreeAction(action) || action.kind === "worktree-prune") {
      const read = await worktreeFacts([action.repo], { sizes: false, only: isWorktreeAction(action) ? action.path : undefined, inUse: input.inUse, layout, prs });
      facts = { ...empty, worktrees: read.facts };
      prunable = read.prunable;
    } else if (action.kind === "cache") {
      facts = { ...empty, caches: (await cacheFacts(false, action.id)).map((cache) => ({ ...cache, bytes: Math.max(cache.bytes, 1) })) };
    } else {
      const factories = await factoryRoots(input);
      facts = { ...empty, docker: (await dockerFacts(factories, layout, prs)).docker };
    }
    const item = (await guardItems(classify(facts, prunable, now, home, layout), layout, mains)).find((entry) => entry.id === request.id) ?? null;
    const worktree = isWorktreeAction(action) ? (facts.worktrees.find((fact) => fact.path === action.path) ?? null) : null;
    return { item, worktree };
  }

  async function cleanOne(request: CleanRequest, input: ScanInput): Promise<CleanResult> {
    const result = (outcome: CleanResult["outcome"], message: string): CleanResult => ({ id: request.id, title: request.title, outcome, message, bytes: outcome === "removed" ? request.bytes : 0 });
    try {
      // The slow walk goes first, so the facts the guard judges are read right before the command.
      const mains = isWorktreeAction(request.action) ? [...new Set([request.action.repo, ...(await findRepos(input))])] : [];
      const { item: fresh, worktree } = await recheck(request, input, mains);
      if (fresh === null) return result("refused", "Этого уже нет: обновите список");
      if (fresh.group === "keep" || fresh.group === "protected") return result("refused", fresh.reasons[0] ?? "Теперь это нельзя удалять");
      if (RANK[fresh.group] > RANK[request.group]) return result("refused", `Теперь это «спросить»: ${fresh.reasons[0] ?? "изменилось с момента скана"}`);
      if (fresh.fingerprint !== request.fingerprint || JSON.stringify(fresh.action) !== JSON.stringify(request.action))
        return result("refused", "Изменилось с момента скана: обновите список");
      const action = request.action;
      const ctx: GuardContext = { ...guard, layout: input.layout };
      assertActionScope(action, ctx.layout);
      if (isWorktreeAction(action)) {
        if (worktree === null) return result("refused", "git больше не видит эту ворктри");
        assertWorktreeRemovable({ ...worktree, runStatus: worktree.factory === null ? undefined : worktree.factory.status }, action.kind === "worktree-submodules");
        const listed = parseWorktreeList((await git(action.repo, "worktree", "list", "--porcelain")).stdout).map((entry) => entry.path);
        assertLinkedWorktree(action.path, action.repo, listed, ctx);
        assertRemovableFolder(action.path, await realpath(action.path), ctx, mains);
      }
      if (action.kind === "worktree-prune") assertCleanPath(action.repo);
      const commands = commandsFor(action);
      for (const argv of commands) assertAllowedCommand(argv, action);
      for (const [index, argv] of commands.entries()) {
        const done = await run(argv, 15 * 60_000);
        if (done.code !== 0) {
          const said = (done.stderr || done.stdout).trim().split("\n").pop() || `${argv.join(" ")}: код ${done.code}`;
          const explained = explainRefusal(said);
          // A refusal of the first command leaves everything in place; a later one, part removed.
          if (explained !== null && index === 0) return result("refused", explained);
          return result("failed", index > 0 ? `Удалено не всё: ${explained ?? said}` : said);
        }
      }
      if (isWorktreeAction(action) && (await exists(action.path))) return result("failed", "git сообщил об успехе, но папка осталась");
      return result("removed", isWorktreeAction(action) ? "Ворктри удалена, ветка осталась" : "Удалено");
    } catch (error) {
      if (error instanceof GuardRefusal) return result("refused", error.message);
      return result("failed", error instanceof Error ? error.message : String(error));
    }
  }

  async function clean(requests: CleanRequest[], raw: ScanInput): Promise<CleanResult[]> {
    const input = expand(raw);
    const results: CleanResult[] = [];
    for (const request of requests) results.push(await cleanOne(request, input));
    return results;
  }

  /**
   * Copies Claude Code transcripts to the archive folder as APFS clones, a second account's (`second`, its config
   * folder) to `claude-second/`. An archived copy is replaced only by a snapshot that contains all of it; anything
   * else goes beside it as `<name>.v<mtime>`. Nothing is deleted.
   */
  async function archive(
    input: Pick<Layout, "archive"> & { second?: string | null },
  ): Promise<{ copied: number; updated: number; versions: number; failed: string[] }> {
    const counts = { copied: 0, updated: 0, versions: 0, failed: [] as string[] };
    const root = archiveFolder(input, home);
    if (root === null) return counts;
    const main = resolve(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects");
    const trees = [{ source: main, target: join(root, "claude", "projects") }];
    const second = input.second ? resolve(archiveFolder({ archive: input.second }, home)!, "projects") : null;
    const realOf = (path: string) => realpath(path).catch(() => path);
    // Both accounts can share one folder through a link.
    if (second !== null && (await realOf(second)) !== (await realOf(main))) trees.push({ source: second, target: join(root, "claude-second", "projects") });
    const scratch = join(root, ".partial");
    const listings = new Map<string, string[]>();
    const listing = async (dir: string) => {
      let names = listings.get(dir);
      if (names === undefined) listings.set(dir, (names = await readdir(dir).catch(() => [])));
      return names;
    };
    let serial = 0;
    for (const { source, target } of trees) {
      const files = (await readdir(source, { recursive: true, withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile());
      for (const entry of files) {
        const from = join(entry.parentPath ?? (entry as unknown as { path: string }).path, entry.name);
        const to = join(target, from.slice(source.length + 1));
        const dir = dirname(to);
        const ext = extname(to);
        const stem = basename(to, ext);
        const partial = join(scratch, `${process.pid}-${serial++}`);
        try {
          const src = await stat(from);
          // The newest of the copy and its versions is the one a growing file continues.
          const pattern = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.v(\\d+)(?:-(\\d+))?${ext.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
          const versions = (await listing(dir))
            .map((name) => ({ name, match: pattern.exec(name) }))
            .filter((found) => found.match !== null)
            .sort((a, b) => Number(a.match![1]) - Number(b.match![1]) || Number(a.match![2] ?? 0) - Number(b.match![2] ?? 0));
          const head = versions.length > 0 ? join(dir, versions[versions.length - 1]!.name) : to;
          // Only a missing copy counts as none; any other error must not lead to writing over it.
          const current = await stat(head).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return null;
            throw error;
          });
          if (current !== null && current.size === src.size && Math.floor(current.mtimeMs) === Math.floor(src.mtimeMs)) continue;
          await mkdir(scratch, { recursive: true });
          await mkdir(dir, { recursive: true });
          await copyFile(from, partial, constants.COPYFILE_FICLONE);
          await utimes(partial, src.atime, src.mtime);
          const snapshot = await stat(partial);
          if (current === null) {
            await rename(partial, to);
            counts.copied += 1;
          } else if (snapshot.size >= current.size && (await prefixEqual(head, partial, current.size))) {
            if (snapshot.size === current.size) {
              await unlink(partial);
              await utimes(head, src.atime, src.mtime);
            } else {
              // The snapshot holds every byte of the old copy and more: nothing is lost by the swap.
              await rename(partial, head);
              counts.updated += 1;
            }
          } else {
            const taken = new Set(await listing(dir));
            const stamp = Math.floor(src.mtimeMs);
            let name = `${stem}.v${stamp}${ext}`;
            for (let n = 2; taken.has(name); n += 1) name = `${stem}.v${stamp}-${n}${ext}`;
            await rename(partial, join(dir, name));
            listings.delete(dir);
            counts.versions += 1;
          }
        } catch (error) {
          counts.failed.push(`${from}: ${error instanceof Error ? error.message : String(error)}`);
          await unlink(partial).catch(() => undefined);
        }
      }
    }
    return counts;
  }

  return { scan, clean, archive };
}
