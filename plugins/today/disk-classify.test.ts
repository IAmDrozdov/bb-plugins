import { describe, expect, it } from "vitest";
import {
  areasOf,
  classify,
  classifyCache,
  classifyDocker,
  classifyPrunable,
  classifyStand,
  classifyWorktree,
  type DockerFact,
  type Facts,
  type StandFact,
  type WorktreeFact,
} from "./disk-classify";
import { actionSchema } from "./disk-model";

const HOME = "/Users/me";
const LAYOUT = { runsFolder: "agent_runs", standPrefixes: ["task", "job"], archive: "" };
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 16, 10);
const HEAD = "a".repeat(40);

const worktree = (overrides: Partial<WorktreeFact> = {}): WorktreeFact => ({
  repo: `${HOME}/work/team/mono`,
  path: `${HOME}/projects/harness/agent_runs/runs/TASK-102/worktrees/frontend`,
  exists: true,
  bytes: 400 * 1024 ** 2,
  head: HEAD,
  branch: "feature/TASK-102-frontend",
  locked: false,
  dirty: 0,
  operation: null,
  submodules: false,
  submoduleChecks: [],
  remoteContains: ["origin/feature/TASK-102-frontend"],
  pr: { number: 440, url: "https://github.com/acme/mono/pull/440", state: "MERGED", headOid: HEAD },
  prKnown: true,
  ignoredUnique: [],
  lastActivity: NOW - 20 * DAY,
  processes: 0,
  inBbEnvironment: false,
  factory: { root: `${HOME}/projects/harness`, key: "TASK-102", status: "delivered" },
  ...overrides,
});

describe("worktrees", () => {
  it("a merged, clean, idle worktree is safe, with a removal that names its HEAD", () => {
    const item = classifyWorktree(worktree(), NOW, HOME, LAYOUT);
    expect(item.group).toBe("safe");
    expect(item.reasons[0]).toContain("PR #440 слит");
    expect(item.action).toEqual({ kind: "worktree", repo: `${HOME}/work/team/mono`, path: worktree().path, head: HEAD });
    expect(item.title).toBe("TASK-102 · frontend");
    expect(item.area).toBe("wt:harness");
  });

  it("a squash merge counts only when the PR's head is the worktree's HEAD", () => {
    const item = classifyWorktree(worktree({ remoteContains: [], pr: { number: 440, url: "u", state: "MERGED", headOid: "b".repeat(40) } }), NOW, HOME, LAYOUT);
    expect(item.group).toBe("ask");
    expect(item.reasons[0]).toContain("коммиты после него");
  });

  it("a commit already in origin/main without a merged PR is the owner's call", () => {
    const item = classifyWorktree(worktree({ pr: null, remoteContains: ["origin/main"] }), NOW, HOME, LAYOUT);
    expect(item.group).toBe("ask");
    expect(item.reasons[0]).toContain("PR не найден, но коммит уже в origin/main");
  });

  it.each<[string, Partial<WorktreeFact>, RegExp]>([
    ["uncommitted changes", { dirty: 3 }, /незакоммиченные/],
    ["an unreadable status", { dirty: -1 }, /статус/],
    ["a lock", { locked: true }, /заблокирована/],
    ["a rebase left half done", { operation: "rebase" }, /rebase/],
    ["submodules none of which could be read", { submodules: true }, /Подмодули есть, но ни один не прочитан/],
    ["a process inside", { processes: 2 }, /процесс/],
    ["lsof that did not answer", { processes: -1 }, /lsof/],
    ["a bb environment", { inBbEnvironment: true }, /окружение bb/],
    ["an open factory run", { factory: { root: "/f", key: "TASK-1", status: "in_progress" } }, /не закрыт \(record\.json: in_progress\)/],
    ["a run status it does not know", { factory: { root: "/f", key: "TASK-1", status: "blocked" } }, /не закрыт \(record\.json: blocked\)/],
    ["a factory run without record.json", { factory: { root: "/f", key: "TASK-1", status: null } }, /нет record\.json/],
    ["an ignored file of its own, which git would delete", { ignoredUnique: ["app/.env"] }, /app\/\.env/],
    ["ignored files git could not list", { ignoredUnique: null }, /игнорируемые файлы/],
    ["a detached HEAD seen on no remote", { branch: null, remoteContains: [] }, /пропадут/],
    ["no HEAD", { head: null }, /HEAD/],
  ])("%s keeps it, and a kept item has no action", (_, overrides, reason) => {
    const item = classifyWorktree(worktree(overrides), NOW, HOME, LAYOUT);
    expect(item.group).toBe("keep");
    expect(item.action).toBeNull();
    expect(item.reasons.join(" ")).toMatch(reason);
  });

  it.each<[string, Partial<WorktreeFact>, RegExp]>([
    ["gh that did not answer", { prKnown: false, pr: null, remoteContains: ["origin/feature/x"] }, /gh не ответил/],
    ["an open PR", { pr: { number: 1, url: "u", state: "OPEN", headOid: HEAD } }, /ещё открыт/],
    ["a PR closed unmerged", { pr: { number: 1, url: "u", state: "CLOSED", headOid: HEAD } }, /без слияния/],
    ["no PR and nothing pushed", { pr: null, remoteContains: [] }, /Коммитов нет на GitHub/],
    ["work three days ago", { lastActivity: NOW - 3 * DAY }, /3 дня назад/],
  ])("%s puts it in ask, with an action", (_, overrides, reason) => {
    const item = classifyWorktree(worktree(overrides), NOW, HOME, LAYOUT);
    expect(item.group).toBe("ask");
    expect(item.action?.kind).toBe("worktree");
    expect(item.reasons.join(" ")).toMatch(reason);
  });

  const sub = { name: "vendor/lib", head: "c".repeat(40), dirty: 0, operation: null, ignoredUnique: [], stashes: 0, unpushed: 0, localRefs: [], worktrees: 0 };
  it("a worktree whose submodules could lose nothing goes by --force, and a submodule that moves changes the fingerprint", () => {
    const item = classifyWorktree(worktree({ submodules: true, submoduleChecks: [sub] }), NOW, HOME, LAYOUT);
    expect(item.group).toBe("safe");
    expect(item.action).toMatchObject({ kind: "worktree-submodules" });
    expect(item.reasons.join(" ")).toMatch(/Подмодули \(1\) проверены/);
    const moved = classifyWorktree(worktree({ submodules: true, submoduleChecks: [{ ...sub, head: "d".repeat(40) }] }), NOW, HOME, LAYOUT);
    expect(moved.fingerprint).not.toBe(item.fingerprint);
  });
  it.each<[string, WorktreeFact["submoduleChecks"], RegExp]>([
    ["a stash", [{ ...sub, stashes: 1 }], /stash/],
    ["commits on no remote", [{ ...sub, unpushed: 2 }], /не на GitHub: 2/],
    ["a file of its own", [{ ...sub, ignoredUnique: [".env"] }], /\.env/],
    ["nothing readable", null, /Не удалось проверить подмодули/],
  ])("a submodule with %s keeps the worktree", (_, checks, reason) => {
    const item = classifyWorktree(worktree({ submodules: true, submoduleChecks: checks }), NOW, HOME, LAYOUT);
    expect(item).toMatchObject({ group: "keep", action: null });
    expect(item.reasons[0]).toMatch(reason);
  });

  it("names a worktree outside a factory by its repository and branch, as one branch lives in several repositories", () => {
    expect(classifyWorktree(worktree({ factory: null, path: `${HOME}/work/agents/worktrees/x` }), NOW, HOME, LAYOUT).title).toBe("mono · feature/TASK-102-frontend");
  });

  it("changes of HEAD or branch change the fingerprint", () => {
    const a = classifyWorktree(worktree(), NOW, HOME, LAYOUT).fingerprint;
    expect(classifyWorktree(worktree({ head: "c".repeat(40), pr: null, remoteContains: ["origin/main"] }), NOW, HOME, LAYOUT).fingerprint).not.toBe(a);
  });
});

const stand = (overrides: Partial<StandFact> = {}): StandFact => ({
  key: "task101",
  containers: [
    { name: "task101-pg", state: "exited", finishedAt: NOW - 30 * DAY, namedVolumes: [], bytes: 300 },
    { name: "task101-redis", state: "exited", finishedAt: NOW - 30 * DAY, namedVolumes: ["task101_redis"], bytes: 90 },
  ],
  looseVolumes: [{ name: "task101_cache", bytes: 10 }],
  run: { root: "/f", key: "TASK-101", status: "delivered", prs: [{ url: "u", state: "MERGED" }], listed: true },
  ...overrides,
});

describe("stands", () => {
  it("a stopped stand of a merged task is safe and removes its containers and named volumes", () => {
    const item = classifyStand(stand(), NOW);
    expect(item.group).toBe("safe");
    expect(item.bytes).toBe(400);
    expect(item.action).toEqual({ kind: "containers", names: ["task101-pg", "task101-redis"], volumes: ["task101_cache", "task101_redis"] });
  });
  it("a running container keeps the whole stand", () => {
    const running = stand();
    running.containers[0]!.state = "running";
    expect(classifyStand(running, NOW)).toMatchObject({ group: "keep", action: null });
  });
  const run = (status: string | null, state: "MERGED" | "OPEN" | "CLOSED" | null, listed = true): StandFact["run"] => ({
    root: "/f",
    key: "TASK-101",
    status,
    prs: [{ url: "u", state }],
    listed,
  });
  it.each<[string, Partial<StandFact>, RegExp]>([
    ["no factory run", { run: null }, /Нет прогона/],
    ["an open PR", { run: run(null, "OPEN") }, /ещё в работе/],
    ["gh without an answer", { run: run(null, null) }, /gh не ответил/],
    ["a run still open although its PRs merged", { run: run("in_progress", "MERGED") }, /ещё открыт \(record\.json: in_progress\), хотя PR слиты/],
    ["containers its stand.json does not name", { run: run("delivered", "MERGED", false) }, /узнан только по имени/],
    ["a run status it does not know, PRs merged or not", { run: run("blocked", "MERGED") }, /не закрыт \(record\.json: blocked\)/],
  ])("%s puts it in ask", (_, overrides, reason) => {
    const item = classifyStand(stand(overrides), NOW);
    expect(item.group).toBe("ask");
    expect(item.reasons.join(" ")).toMatch(reason);
  });
  it("a stand stopped two days ago waits", () => {
    const fresh = stand();
    for (const container of fresh.containers) container.finishedAt = NOW - 2 * DAY;
    expect(classifyStand(fresh, NOW).group).toBe("ask");
  });
  it("a delivered run is closed even without PRs", () => {
    expect(classifyStand(stand({ run: { root: "/f", key: "TASK-101", status: "delivered", prs: [], listed: true } }), NOW).group).toBe("safe");
  });
  it("volumes left by a closed run's stand go on their own, in a valid action", () => {
    const item = classifyStand(stand({ containers: [], looseVolumes: [{ name: "task101_pg", bytes: 7 }] }), NOW);
    expect(item).toMatchObject({ group: "safe", bytes: 7, action: { kind: "containers", names: [], volumes: ["task101_pg"] } });
    expect(actionSchema.safeParse(item.action).success).toBe(true);
  });
  it("merged PRs make it safe when the run's status says nothing", () => {
    expect(classifyStand(stand({ run: run(null, "MERGED") }), NOW).group).toBe("safe");
  });
  it("a container that never ran says nothing about when the stand stopped", () => {
    const never = stand();
    never.containers[0]!.state = "created";
    never.containers[0]!.finishedAt = null;
    const item = classifyStand(never, NOW);
    expect(item.group).toBe("ask");
    expect(item.reasons.join(" ")).toMatch(/Не видно, когда стенд остановлен/);
  });
});

describe("docker", () => {
  const docker: DockerFact = {
    available: true,
    stands: [],
    others: [
      { name: "shared_db", state: "exited", finishedAt: NOW - 60 * DAY, namedVolumes: ["shared_data"], bytes: 5 },
      { name: "shared-db", state: "running", finishedAt: null, namedVolumes: [], bytes: 7 },
    ],
    orphanVolumes: [{ name: "abc123", bytes: 100 }],
    images: [
      { id: `sha256:${"1".repeat(64)}`, tags: [], bytes: 50, containers: 0 },
      { id: `sha256:${"2".repeat(64)}`, tags: [], bytes: 70, containers: 0 },
      { id: `sha256:${"3".repeat(64)}`, tags: ["postgres:16"], bytes: 400, containers: 2 },
      { id: `sha256:${"4".repeat(64)}`, tags: ["python:3.12"], bytes: 1600, containers: 0 },
    ],
    buildCache: 2900,
  };
  const items = classifyDocker(docker, NOW);
  const byId = (id: string) => items.find((item) => item.id === id);
  it("a container no stand claims is asked about, and its named volumes stay", () => {
    expect(byId("ctr:shared_db")).toMatchObject({ group: "ask", detail: "тома останутся: shared_data", action: { kind: "containers", names: ["shared_db"], volumes: [] } });
    expect(byId("ctr:shared-db")).toMatchObject({ group: "keep", action: null });
  });
  it("a volume with no container is asked about", () => {
    expect(byId("vol:abc123")).toMatchObject({ group: "ask", action: { kind: "volume", name: "abc123" } });
  });
  it("untagged images go together and are safe; a used image stays; an unused tag is asked about", () => {
    expect(byId("docker:dangling")).toMatchObject({ group: "safe", bytes: 120, action: { kind: "docker-dangling" } });
    expect(byId(`img:sha256:${"3".repeat(64)}`)).toMatchObject({ group: "keep", action: null });
    expect(byId(`img:sha256:${"4".repeat(64)}`)).toMatchObject({ group: "ask", action: { kind: "image" } });
  });
  it("the build cache is safe", () => {
    expect(byId("docker:builder")).toMatchObject({ group: "safe", bytes: 2900 });
  });
  it("Docker that is not running yields no items", () => {
    expect(classifyDocker({ ...docker, available: false }, NOW)).toEqual([]);
  });
});

describe("caches", () => {
  it("a package cache with its tool is safe", () => {
    expect(classifyCache({ id: "uv", path: `${HOME}/.cache/uv`, bytes: 74, available: true }, HOME)).toMatchObject({ group: "safe", action: { kind: "cache", id: "uv" } });
  });
  it("uv is not offered while uv processes hold its cache, and says it frees less than it shows", () => {
    const busy = classifyCache({ id: "uv", path: "/u", bytes: 74, available: true, busy: 5 }, HOME);
    expect(busy).toMatchObject({ group: "keep", action: null });
    expect(busy.reasons[0]).toMatch(/работают процессы uv \(5\)/);
    expect(classifyCache({ id: "uv", path: "/u", bytes: 74, available: true, busy: 0 }, HOME).reasons[1]).toMatch(/клоны/);
  });
  it("Homebrew is asked about: cleanup also removes old versions", () => {
    expect(classifyCache({ id: "brew", path: "/b", bytes: 1, available: true }, HOME).group).toBe("ask");
  });
  it("a folder without a cleanup command is never offered", () => {
    expect(classifyCache({ id: "playwright", path: "/p", bytes: 1, available: false }, HOME)).toMatchObject({ group: "keep", action: null });
    expect(classifyCache({ id: "huggingface", path: "/h", bytes: 1, available: false }, HOME)).toMatchObject({ group: "keep", action: null });
  });
  it("a missing tool keeps its cache", () => {
    expect(classifyCache({ id: "pnpm", path: "/p", bytes: 1, available: false }, HOME)).toMatchObject({ group: "keep", action: null });
  });
});

describe("the whole scan", () => {
  const facts: Facts = {
    worktrees: [worktree(), worktree({ path: `${HOME}/work/agents/worktrees/x`, dirty: 1, factory: null }), worktree({ exists: false })],
    docker: { available: true, stands: [stand()], others: [], orphanVolumes: [], images: [], buildCache: 0 },
    caches: [
      { id: "uv", path: "/u", bytes: 74, available: true },
      { id: "npm", path: "/n", bytes: 0, available: true },
    ],
    protected: [{ id: "claude", title: "Сессии Claude Code", path: `${HOME}/.claude/projects`, bytes: 5 * 1024 ** 3 }],
  };
  const items = classify(facts, new Map([[`${HOME}/work/team/mono`, [`${HOME}/work/agents/worktrees/a`, `${HOME}/work/agents/worktrees/b`]]]), NOW, HOME, LAYOUT);

  it("sessions are protected and carry no action", () => {
    expect(items.find((item) => item.id === "protected:claude")).toMatchObject({ group: "protected", action: null, bytes: 5 * 1024 ** 3 });
  });
  it("no kept or protected item ever carries an action", () => {
    for (const item of items) if (item.group === "keep" || item.group === "protected") expect(item.action).toBeNull();
  });
  it("records of deleted folders become one prune per repository", () => {
    expect(items.find((item) => item.id === `prune:${HOME}/work/team/mono`)).toMatchObject({ group: "safe", bytes: 0, action: { kind: "worktree-prune" } });
  });
  it("a record that may point to a drive not mounted is the owner's call, and the records are the fingerprint", () => {
    const away = classifyPrunable(`${HOME}/work/p`, ["/Volumes/ssd/wt", `${HOME}/work/x`], HOME);
    expect(away.group).toBe("ask");
    expect(away.reasons[0]).toMatch(/отключённом диске: \/Volumes\/ssd\/wt/);
    expect(away.fingerprint).toBe(`${HOME}/work/x\n/Volumes/ssd/wt`);
  });
  it("an empty cache is left out", () => {
    expect(items.some((item) => item.id === "cache:npm")).toBe(false);
  });
  it("areas sum items per group, the largest first", () => {
    const areas = areasOf(items, new Map([["protected:claude", "Сессии Claude Code"]]), LAYOUT);
    expect(areas[0]).toMatchObject({ id: "protected:claude", title: "Сессии Claude Code", protected: 5 * 1024 ** 3 });
    const worktrees = areas.find((area) => area.id === "wt:agents");
    expect(worktrees).toMatchObject({ title: "Ворктри agents", keep: 400 * 1024 ** 2 });
  });
});
