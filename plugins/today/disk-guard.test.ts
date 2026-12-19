import { describe, expect, it } from "vitest";
import {
  assertActionScope,
  assertAllowedCommand,
  assertCleanPath,
  assertLinkedWorktree,
  assertRemovableFolder,
  assertWorktreeRemovable,
  commandsFor,
  GuardRefusal,
  type SubmoduleCheck,
  type WorktreeCheck,
} from "./disk-guard";
import { actionSchema, layoutSchema, type Action } from "./disk-model";

const HOME = "/Users/me";
const LAYOUT = { runsFolder: "agent_runs", standPrefixes: ["task", "job"], archive: "~/transcripts" };
const ctx = { home: HOME, caseInsensitive: true, layout: LAYOUT };
const MAINS = [`${HOME}/work/team/mono`, `${HOME}/work/api`, `${HOME}/projects/harness`];
const removable = (path: string, real = path) => () => assertRemovableFolder(path, real, ctx, MAINS);

describe("folders the cleanup may never delete", () => {
  const refused: [string, string][] = [
    ["the root", "/"],
    ["/Users", "/Users"],
    ["the home folder", HOME],
    ["~/work", `${HOME}/work`],
    ["~/work/team", `${HOME}/work/team`],
    ["~/projects", `${HOME}/projects`],
    ["a main checkout", `${HOME}/work/team/mono`],
    ["a folder above a main checkout", `${HOME}/work/team`],
    ["~/.claude", `${HOME}/.claude`],
    ["a Claude transcript folder", `${HOME}/.claude/projects/-Users-me-work/abc`],
    ["Claude transcripts in another case", `${HOME}/.Claude/Projects/x`],
    ["Codex sessions", `${HOME}/.codex/sessions/2026`],
    ["bb thread storage", `${HOME}/.bb/thread-storage/thr_1`],
    ["the plugin database folder", `${HOME}/.bb/plugins/today`],
    ["the transcript archive", `${HOME}/transcripts/claude/projects`],
    ["Cursor chats", `${HOME}/Library/Application Support/Cursor/User/globalStorage`],
    ["Docker's disk", `${HOME}/Library/Containers/com.docker.docker/Data`],
    ["keys", `${HOME}/.ssh/keys/a`],
    ["documents", `${HOME}/Documents/work/notes`],
    ["a factory run folder", `${HOME}/projects/harness/agent_runs/runs/TASK-101`],
    ["a factory run's telemetry", `${HOME}/projects/harness/agent_runs/runs/TASK-101/monitoring`],
    ["the factory runs folder", `${HOME}/projects/harness/agent_runs/runs`],
    ["outside the home folder", "/private/tmp/claude-501/x/wt/mono"],
    ["two levels below home", `${HOME}/work/agents`],
    ["~/.cursor", `${HOME}/.cursor`],
    ["~/.cursor/worktrees", `${HOME}/.cursor/worktrees`],
    ["Cursor's own data", `${HOME}/.cursor/projects/abc/def`],
    ["a Cursor worktree's subfolder", `${HOME}/.cursor/worktrees/api/abc/src`],
  ];
  it.each(refused)("refuses %s", (_, path) => {
    expect(removable(path)).toThrow(GuardRefusal);
  });

  it("refuses a worktree path that resolves into a protected folder", () => {
    expect(removable(`${HOME}/work/agents/worktrees/link`, `${HOME}/.claude/projects/x`)).toThrow(/Защищённая/);
  });

  it.each([
    ["a relative path", "work/agents/worktrees/x"],
    ["a path with ..", `${HOME}/work/agents/worktrees/../../../.claude`],
    ["a trailing slash", `${HOME}/work/agents/worktrees/x/`],
    ["a doubled slash", `${HOME}/work//agents/worktrees/x`],
    ["a newline", `${HOME}/work/agents/worktrees/x\n${HOME}/.claude`],
    ["a NUL", `${HOME}/work/agents/worktrees/x\0`],
  ])("refuses %s", (_, path) => {
    expect(() => assertCleanPath(path)).toThrow(GuardRefusal);
    expect(removable(path)).toThrow(GuardRefusal);
  });

  it.each([
    `${HOME}/work/agents/worktrees/api-cleanup`,
    `${HOME}/projects/harness/agent_runs/runs/TASK-101/worktrees/mono`,
    `${HOME}/projects/harness/agent_runs/reviews/TASK-103/worktrees/frontend__base`,
    `${HOME}/work/team/mono/.claude/worktrees/calm-example`,
    `${HOME}/.cursor/worktrees/api/abc`,
  ])("allows the worktree %s", (path) => {
    expect(removable(path)).not.toThrow();
  });
});

it("takes the runs folder from the layout, whatever it is called", () => {
  const other = { ...ctx, layout: { ...LAYOUT, runsFolder: "my.runs" } };
  const at = (path: string) => () => assertRemovableFolder(`${HOME}/side/fac/${path}`, `${HOME}/side/fac/${path}`, other, MAINS);
  expect(at("my.runs/runs/TASK-1/worktrees/api")).not.toThrow();
  expect(at("my.runs/runs/TASK-1/logs")).toThrow(/В папке фабрики/);
  expect(at("my.runs/runs/TASK-1")).toThrow(/В папке фабрики/);
  expect(at("myXruns/runs/TASK-1")).not.toThrow();
});

it("refuses a layout that is not a plain folder name and plain prefixes", () => {
  for (const runsFolder of ["", ".", "..", "a/b", "../x", "a b"]) expect(layoutSchema.safeParse({ ...LAYOUT, runsFolder }).success).toBe(false);
  for (const archive of ["", "~/transcripts", "/Volumes/ssd/a b", "~/.archive/claude"]) expect(layoutSchema.safeParse({ ...LAYOUT, archive }).success).toBe(true);
  for (const archive of ["~", "/", "~/", "~/..", "~/a/../b", "/a//b", "a/b", "~me/a", "/a\nb", "/a/."]) expect(layoutSchema.safeParse({ ...LAYOUT, archive }).success).toBe(false);
  for (const prefix of ["", "a1", "a|b", ".*"]) expect(layoutSchema.safeParse({ ...LAYOUT, standPrefixes: [prefix] }).success).toBe(false);
  expect(layoutSchema.safeParse(LAYOUT).success).toBe(true);
});

it("seals the folders the environment names, such as CLAUDE_CONFIG_DIR", () => {
  const sealed = { ...ctx, sealed: [`${HOME}/work/tools/claude-config`] };
  expect(() => assertRemovableFolder(`${HOME}/work/tools/claude-config/worktrees/x`, `${HOME}/work/tools/claude-config/worktrees/x`, sealed, MAINS)).toThrow(GuardRefusal);
  expect(() => assertRemovableFolder(`${HOME}/work/tools/other/x`, `${HOME}/work/tools/other/x`, sealed, MAINS)).not.toThrow();
  const slashed = { ...ctx, sealed: [`${HOME}/work/tools/claude-config/`] };
  expect(() => assertRemovableFolder(`${HOME}/work/tools/claude-config/x/y`, `${HOME}/work/tools/claude-config/x/y`, slashed, MAINS)).toThrow(GuardRefusal);
});

describe("a worktree whose removal could lose something", () => {
  const ok: WorktreeCheck = {
    locked: false,
    dirty: 0,
    operation: null,
    submodules: false,
    submoduleChecks: [],
    ignoredUnique: [],
    processes: 0,
    inBbEnvironment: false,
    branch: "feature/x",
    remoteContains: [],
    runStatus: undefined,
  };
  it("passes a clean worktree on a branch outside a factory, and one of a delivered run", () => {
    expect(() => assertWorktreeRemovable(ok)).not.toThrow();
    expect(() => assertWorktreeRemovable({ ...ok, runStatus: "delivered" })).not.toThrow();
    expect(() => assertWorktreeRemovable({ ...ok, branch: null, remoteContains: ["origin/main"] })).not.toThrow();
  });
  it.each<[string, Partial<WorktreeCheck>]>([
    ["locked", { locked: true }],
    ["changed files", { dirty: 2 }],
    ["an unreadable status", { dirty: -1 }],
    ["a rebase in progress", { operation: "rebase" }],
    ["checked-out submodules", { submodules: true }],
    ["an ignored file of its own", { ignoredUnique: [".env"] }],
    ["ignored files that could not be listed", { ignoredUnique: null }],
    ["a process inside", { processes: 1 }],
    ["lsof without an answer", { processes: -1 }],
    ["a bb environment on it", { inBbEnvironment: true }],
    ["commits on no branch and no remote", { branch: null, remoteContains: [] }],
    ["an open run", { runStatus: "in_progress" }],
    ["a run status it does not know", { runStatus: "blocked" }],
    ["a run without a record", { runStatus: null }],
  ])("refuses %s", (_, change) => {
    expect(() => assertWorktreeRemovable({ ...ok, ...change })).toThrow(GuardRefusal);
  });

  const sub: SubmoduleCheck = { name: "vendor/lib", head: "c".repeat(40), dirty: 0, operation: null, ignoredUnique: [], stashes: 0, unpushed: 0, localRefs: [], worktrees: 0 };
  it("lets --force through only for submodules that could lose nothing", () => {
    expect(() => assertWorktreeRemovable({ ...ok, submodules: true, submoduleChecks: [sub] }, true)).not.toThrow();
    expect(() => assertWorktreeRemovable({ ...ok, submodules: false }, true)).toThrow(/--force не нужен/);
  });
  it.each<[string, WorktreeCheck["submoduleChecks"], RegExp]>([
    ["submodules it could not read", null, /Не удалось проверить подмодули/],
    ["submodules of which none was read", [], /ни один не прочитан/],
    ["a submodule with changes", [{ ...sub, dirty: 2 }], /незакоммиченные/],
    ["a submodule on another commit", [{ ...sub, dirty: 1 }], /незакоммиченные/],
    ["a submodule whose status is unknown", [{ ...sub, dirty: -1 }], /статус/],
    ["a submodule mid-rebase", [{ ...sub, operation: "rebase" }], /rebase/],
    ["a submodule with an ignored file of its own", [{ ...sub, ignoredUnique: [".env"] }], /\.env/],
    ["a submodule whose ignored files are unknown", [{ ...sub, ignoredUnique: null }], /игнорируемые/],
    ["a submodule with a stash", [{ ...sub, stashes: 1 }], /stash/],
    ["a submodule with commits on no remote", [{ ...sub, unpushed: 3 }], /не на GitHub: 3/],
    ["a submodule whose remotes are unknown", [{ ...sub, unpushed: -1 }], /всё ли на GitHub/],
    ["a submodule without HEAD", [{ ...sub, head: null }], /HEAD/],
    ["a submodule with a branch no remote has", [{ ...sub, localRefs: ["ветка wip"] }], /только здесь: ветка wip/],
    ["a submodule whose refs are unknown", [{ ...sub, localRefs: null }], /ветки и теги/],
    ["a submodule with worktrees of its own", [{ ...sub, worktrees: 1 }], /свои ворктри/],
    ["a submodule whose worktrees are unknown", [{ ...sub, worktrees: -1 }], /его ворктри/],
    ["one bad submodule among good ones", [sub, { ...sub, name: "b", stashes: 1 }], /Подмодуль b/],
  ])("refuses a forced removal with %s", (_, checks, reason) => {
    expect(() => assertWorktreeRemovable({ ...ok, submodules: true, submoduleChecks: checks }, true)).toThrow(reason);
  });
});

describe("volumes a removal may take", () => {
  it("takes only volumes that carry the stand's own prefix", () => {
    expect(() => assertActionScope({ kind: "containers", names: ["task101-pg", "task101-redis"], volumes: ["task101_redis", "task101-data"] }, LAYOUT)).not.toThrow();
    expect(() => assertActionScope({ kind: "containers", names: ["shared_db"], volumes: [] }, LAYOUT)).not.toThrow();
    expect(() => assertActionScope({ kind: "containers", names: [], volumes: ["task106_pg", "task106_db-data"] }, LAYOUT)).not.toThrow();
  });
  it.each<[string, Action]>([
    ["a shared volume", { kind: "containers", names: ["task101-pg"], volumes: ["shared-data"] }],
    ["another stand's volume", { kind: "containers", names: ["task101-pg"], volumes: ["task102_pg"] }],
    ["volumes of a container that is not a stand", { kind: "containers", names: ["shared_db"], volumes: ["shared_data"] }],
    ["containers of two stands at once", { kind: "containers", names: ["task1-pg", "task2-pg"], volumes: ["task1_pg"] }],
    ["leftover volumes of two stands", { kind: "containers", names: [], volumes: ["task1_pg", "task2_pg"] }],
    ["leftover volumes of no stand", { kind: "containers", names: [], volumes: ["shared-data"] }],
    ["nothing at all", { kind: "containers", names: [], volumes: [] }],
  ])("refuses %s", (_, action) => {
    expect(() => assertActionScope(action, LAYOUT)).toThrow(GuardRefusal);
  });
  it("knows a stand only by the prefixes of the layout", () => {
    const action: Action = { kind: "containers", names: ["task101-pg"], volumes: ["task101_pg"] };
    expect(() => assertActionScope(action, { ...LAYOUT, standPrefixes: ["job"] })).toThrow(GuardRefusal);
    expect(() => assertActionScope(action, { ...LAYOUT, standPrefixes: [] })).toThrow(GuardRefusal);
  });
});

describe("a worktree git must list", () => {
  const repo = `${HOME}/work/api`;
  const listed = [repo, `${HOME}/work/agents/worktrees/a`];
  it("allows a listed linked worktree", () => {
    expect(() => assertLinkedWorktree(`${HOME}/work/agents/worktrees/a`, repo, listed, ctx)).not.toThrow();
  });
  it("refuses the main checkout", () => {
    expect(() => assertLinkedWorktree(repo, repo, listed, ctx)).toThrow(/основная папка/);
  });
  it("refuses a path git does not list", () => {
    expect(() => assertLinkedWorktree(`${HOME}/work/agents/worktrees/b`, repo, listed, ctx)).toThrow(/не знает/);
  });
  it("refuses when the repo is not the first entry", () => {
    expect(() => assertLinkedWorktree(listed[1]!, `${HOME}/work/other`, listed, ctx)).toThrow(GuardRefusal);
  });
});

describe("commands", () => {
  const actions: Action[] = [
    { kind: "worktree", repo: `${HOME}/work/api`, path: `${HOME}/work/agents/worktrees/a`, head: "a".repeat(40) },
    { kind: "worktree-submodules", repo: `${HOME}/work/api`, path: `${HOME}/work/agents/worktrees/b`, head: "a".repeat(40) },
    { kind: "worktree-prune", repo: `${HOME}/work/api` },
    { kind: "containers", names: ["task101-pg", "task101-redis"], volumes: ["task101_data"] },
    { kind: "volume", name: "task106_cache" },
    { kind: "image", id: `sha256:${"b".repeat(64)}` },
    { kind: "docker-builder" },
    { kind: "docker-dangling" },
    ...(["uv", "npm", "pnpm", "yarn", "pip", "go", "brew"] as const).map((id) => ({ kind: "cache" as const, id })),
  ];

  it.each(actions.map((action) => [action.kind + ("id" in action ? `:${action.id}` : ""), action] as const))(
    "%s runs only allowed commands, none of them rm, and --force only for a worktree with submodules",
    (_, action) => {
      for (const argv of commandsFor(action)) {
        expect(() => assertAllowedCommand(argv, action)).not.toThrow();
        expect(argv[0]).not.toBe("rm");
        if (action.kind === "worktree-submodules") expect(argv.filter((part) => part === "--force")).toHaveLength(1);
        else if (argv[0] === "git" || argv[0] === "docker") expect(argv).not.toContain("--force");
        if (argv[0] === "git") expect(argv).not.toContain("-f");
        if (argv[0] === "docker" && argv[1] !== "builder" && argv[1] !== "image") expect(argv).not.toContain("-f");
      }
    },
  );

  it("removes a worktree with plain git worktree remove, and one with submodules with a single --force", () => {
    expect(commandsFor(actions[0]!)).toEqual([["git", "-C", `${HOME}/work/api`, "worktree", "remove", `${HOME}/work/agents/worktrees/a`]]);
    expect(commandsFor(actions[1]!)).toEqual([["git", "-C", `${HOME}/work/api`, "worktree", "remove", "--force", `${HOME}/work/agents/worktrees/b`]]);
  });

  it("allows --force only for the very worktree a submodule action names", () => {
    const forced = (repo: string, path: string) => ["git", "-C", repo, "worktree", "remove", "--force", path];
    const submodules = actions[1]!;
    expect(() => assertAllowedCommand(forced(`${HOME}/work/api`, `${HOME}/work/agents/worktrees/b`), actions[0]!)).toThrow(GuardRefusal);
    expect(() => assertAllowedCommand(forced(`${HOME}/work/api`, `${HOME}/work/agents/worktrees/other`), submodules)).toThrow(GuardRefusal);
    expect(() => assertAllowedCommand(forced(`${HOME}/work/Other`, `${HOME}/work/agents/worktrees/b`), submodules)).toThrow(GuardRefusal);
    expect(() => assertAllowedCommand([...forced(`${HOME}/work/api`, `${HOME}/work/agents/worktrees/b`).slice(0, 5), "--force", "--force", `${HOME}/work/agents/worktrees/b`], submodules)).toThrow(GuardRefusal);
  });

  it.each([
    ["rm", ["rm", "-rf", `${HOME}/work/x/y/z`]],
    ["a forced worktree removal", ["git", "-C", `${HOME}/work/api`, "worktree", "remove", "--force", `${HOME}/work/a/b/c`]],
    ["a trailing --force", ["git", "-C", `${HOME}/work/api`, "worktree", "remove", `${HOME}/work/a/b/c`, "--force"]],
    ["git clean", ["git", "-C", `${HOME}/work/api`, "clean", "-fdx"]],
    ["git branch -D", ["git", "-C", `${HOME}/work/api`, "branch", "-D", "x"]],
    ["docker rm -f", ["docker", "rm", "-f", "task101-pg"]],
    ["docker volume prune", ["docker", "volume", "prune", "-f"]],
    ["docker system prune", ["docker", "system", "prune", "-a", "-f"]],
    ["docker rmi -f", ["docker", "rmi", "-f", `sha256:${"b".repeat(64)}`]],
    ["docker image prune -a", ["docker", "image", "prune", "-a", "-f"]],
    ["a bad container name", ["docker", "rm", "-v", "../x"]],
    ["an image by name", ["docker", "rmi", "postgres:16"]],
    ["a changed cache command", ["uv", "cache", "clean", "--force"]],
    ["sh", ["sh", "-c", "rm -rf ~"]],
  ])("refuses %s", (_, argv) => {
    expect(() => assertAllowedCommand(argv as string[], actions[0]!)).toThrow(GuardRefusal);
  });
});

describe("the action shape", () => {
  it.each([
    { kind: "worktree", repo: "work/api", path: "/Users/me/work/a/b", head: "a".repeat(40) },
    { kind: "worktree", repo: "/Users/me/work/api", path: "/Users/me/work/a/b", head: "HEAD" },
    { kind: "containers", names: ["a b"], volumes: [] },
    { kind: "containers", names: [], volumes: [] },
    { kind: "volume", name: "-rf" },
    { kind: "image", id: "postgres:16" },
    { kind: "cache", id: "huggingface" },
    { kind: "folder", path: "/Users/me/.claude" },
    { kind: "docker-builder", all: true },
  ])("rejects %j", (value) => {
    expect(actionSchema.safeParse(value).success).toBe(false);
  });
});
