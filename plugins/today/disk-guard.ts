// The last check before the cleanup deletes anything. See README, «Что очистка может удалить».
// It does not trust the classifier: it refuses protected paths and allows only fixed commands.
import { normalize, sep } from "node:path";
import { archiveFolder, type Action, type Layout } from "./disk-model";

export class GuardRefusal extends Error {}

export interface GuardContext {
  home: string;
  /** APFS is case-insensitive by default, so ~/.Claude is ~/.claude. */
  caseInsensitive: boolean;
  /** More sealed folders, such as CLAUDE_CONFIG_DIR or CODEX_HOME when they point elsewhere. */
  sealed?: string[];
  layout: Layout;
}

/** Folders whose content is never deleted: the target may not be one of them, inside one, or above one. */
export function sealedRoots(home: string): { path: string; why: string }[] {
  const at = (relative: string) => `${home}/${relative}`;
  return [
    { path: at(".claude"), why: "транскрипты, история и настройки Claude Code" },
    { path: at(".codex"), why: "сессии и логи Codex" },
    { path: at(".bb"), why: "треды bb и данные плагинов" },
    { path: at("Library"), why: "данные приложений, в том числе чаты Cursor и диск Docker" },
    { path: at(".ssh"), why: "ключи" },
    { path: at(".gnupg"), why: "ключи" },
    { path: at(".config"), why: "настройки" },
    { path: at("Documents"), why: "документы" },
    { path: at("Desktop"), why: "документы" },
    { path: at("Downloads"), why: "загрузки" },
    { path: at("Pictures"), why: "фото" },
  ];
}

/** Folders that may hold a removable worktree but may never be removed themselves, nor anything above them. */
export function anchorRoots(home: string): string[] {
  return ["/", "/Users", home, `${home}/.cursor`, `${home}/.cursor/worktrees`];
}

/** Factory run statuses after which its worktrees may go. */
export const CLOSED_RUN = new Set(["delivered", "abandoned", "handed_off", "decided"]);

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `<runsFolder>/runs|reviews/<KEY>/worktrees/<repo>`: the folder above `runsFolder`, the kind and the key. */
export const runWorktree = ({ runsFolder }: Layout) => new RegExp(`^(.*)/${literal(runsFolder)}/(runs|reviews)/([^/]+)/worktrees/[^/]+$`);
/** The stand a container or volume name starts with, such as `task12`; null for any other name. */
export function standOf(name: string, { standPrefixes }: Layout): string | null {
  if (standPrefixes.length === 0) return null;
  return new RegExp(`^((?:${standPrefixes.map(literal).join("|")})\\d+)[-_]`, "i").exec(name)?.[1]?.toLowerCase() ?? null;
}
function key(path: string, ctx: GuardContext) {
  return ctx.caseInsensitive ? path.toLowerCase() : path;
}
/** `a` is `b` or inside it. */
function within(a: string, b: string, ctx: GuardContext) {
  const [x, y] = [key(a, ctx), key(b, ctx)];
  return x === y || x.startsWith(y === "/" ? "/" : y + sep);
}

/** A path as the guard accepts it: absolute, already normalized, no control characters. */
export function assertCleanPath(path: string): void {
  if (!path.startsWith("/") || /[\0\n\r]/.test(path) || normalize(path) !== path || (path.length > 1 && path.endsWith("/")))
    throw new GuardRefusal(`Путь не в чистой абсолютной форме: ${JSON.stringify(path)}`);
}

/** Refuses a folder the cleanup may never delete. `real` is the path with symlinks resolved. */
export function assertRemovableFolder(path: string, real: string, ctx: GuardContext, mainCheckouts: string[]): void {
  assertCleanPath(path);
  assertCleanPath(real);
  for (const candidate of new Set([path, real])) {
    const extra = (ctx.sealed ?? [])
      .filter((path) => path.startsWith("/"))
      .map((path) => ({ path: normalize(path).replace(/(.)\/+$/, "$1"), why: "данные агента" }));
    const archive = archiveFolder(ctx.layout, ctx.home);
    if (archive !== null) extra.push({ path: archive, why: "архив транскриптов" });
    for (const sealed of [...sealedRoots(ctx.home), ...extra]) {
      if (within(candidate, sealed.path, ctx) || within(sealed.path, candidate, ctx))
        throw new GuardRefusal(`Защищённая папка (${sealed.why}): ${candidate}`);
    }
    // Cursor keeps chats and settings beside its worktrees: only ~/.cursor/worktrees/<repo>/<name>.
    const cursor = `${ctx.home}/.cursor`;
    if (within(candidate, cursor, ctx) && !new RegExp(`^${literal(key(cursor, ctx))}/worktrees/[^/]+/[^/]+$`).test(key(candidate, ctx)))
      throw new GuardRefusal(`В ~/.cursor удалять можно только worktrees/<repo>/<name>: ${candidate}`);
    for (const anchor of [...anchorRoots(ctx.home), ...mainCheckouts]) {
      if (within(anchor, candidate, ctx))
        throw new GuardRefusal(`Это ${anchor === candidate ? "" : "папка над "}${anchor}, её удалять нельзя: ${candidate}`);
    }
    if (!within(candidate, ctx.home, ctx) || key(candidate, ctx) === key(ctx.home, ctx))
      throw new GuardRefusal(`Вне домашней папки: ${candidate}`);
    // Below the home folder at least three levels deep, like ~/work/worktrees/<name>.
    if (candidate.slice(ctx.home.length).split("/").filter(Boolean).length < 3)
      throw new GuardRefusal(`Слишком близко к домашней папке: ${candidate}`);
    // In a factory only `runs|reviews/<KEY>/worktrees/<repo>`: the rest of a run is its telemetry.
    if (`${candidate}/`.includes(`/${ctx.layout.runsFolder}/`) && !runWorktree(ctx.layout).test(candidate))
      throw new GuardRefusal(`В папке фабрики удалять можно только worktrees/<repo>: ${candidate}`);
  }
}

/**
 * Refuses a worktree that git does not list as a linked worktree of `repo` right now.
 * `listed` is `git worktree list` of the repo, the main checkout first.
 */
export function assertLinkedWorktree(path: string, repo: string, listed: string[], ctx: GuardContext): void {
  const [main, ...linked] = listed;
  if (main === undefined || key(main, ctx) !== key(repo, ctx))
    throw new GuardRefusal(`${repo} не основная папка этого репозитория`);
  if (key(path, ctx) === key(main, ctx)) throw new GuardRefusal(`Это основная папка репозитория: ${path}`);
  if (!linked.some((candidate) => key(candidate, ctx) === key(path, ctx)))
    throw new GuardRefusal(`git не знает такой ворктри у ${repo}: ${path}`);
}

/** What a fresh read says about a worktree, right before it is removed. */
export interface WorktreeCheck {
  locked: boolean;
  /** Lines of `git status`; -1 when git could not say. */
  dirty: number;
  operation: string | null;
  submodules: boolean;
  /** Every submodule repository a forced removal would take along; null when they could not be read. */
  submoduleChecks: SubmoduleCheck[] | null;
  /** Ignored files of its own; null when git could not list them. */
  ignoredUnique: string[] | null;
  /** -1 when lsof could not say. */
  processes: number;
  inBbEnvironment: boolean;
  branch: string | null;
  remoteContains: string[];
  /** Undefined outside a factory; null when the run has no readable record. */
  runStatus: string | null | undefined;
}

/** One submodule repository inside a worktree, as read right before a forced removal. */
export interface SubmoduleCheck {
  /** Its path in the worktree, or its folder under the git dir's modules/ when it has no checkout. */
  name: string;
  head: string | null;
  /** -1 when git could not say; 0 for a repository with no checkout. */
  dirty: number;
  operation: string | null;
  ignoredUnique: string[] | null;
  /** 1 when refs/stash exists, -1 when unknown. */
  stashes: number;
  /** Commits reachable from its refs or reflogs that no remote-tracking branch has; -1 when unknown. */
  unpushed: number;
  /** Branches with no same-named remote-tracking branch, tags the main checkout lacks; null when unknown. */
  localRefs: string[] | null;
  /** Its own linked worktrees; -1 when unknown. */
  worktrees: number;
}

/** Why --force could lose something in these submodules; null when every one is clean, pushed and without stash. */
export function submoduleProblem(checks: SubmoduleCheck[] | null): string | null {
  if (checks === null) return "Не удалось проверить подмодули";
  if (checks.length === 0) return "Подмодули есть, но ни один не прочитан";
  for (const sub of checks) {
    const at = `Подмодуль ${sub.name}`;
    if (sub.head === null) return `${at}: не прочитан HEAD`;
    if (sub.dirty !== 0) return sub.dirty < 0 ? `${at}: git не показал статус` : `${at}: есть незакоммиченные изменения`;
    if (sub.operation !== null) return `${at}: не закончен ${sub.operation}`;
    if (sub.ignoredUnique === null) return `${at}: не проверить игнорируемые файлы`;
    if (sub.ignoredUnique.length > 0) return `${at}: --force удалит файлы, которых больше нигде нет: ${sub.ignoredUnique.slice(0, 3).join(", ")}`;
    if (sub.stashes !== 0) return sub.stashes < 0 ? `${at}: не проверить stash` : `${at}: есть stash, --force удалит его`;
    if (sub.unpushed !== 0) return sub.unpushed < 0 ? `${at}: не проверить, всё ли на GitHub` : `${at}: коммитов не на GitHub: ${sub.unpushed} (считая reflog)`;
    if (sub.localRefs === null) return `${at}: не прочитать ветки и теги`;
    if (sub.localRefs.length > 0) return `${at}: есть только здесь: ${sub.localRefs.slice(0, 3).join(", ")}`;
    if (sub.worktrees !== 0) return sub.worktrees < 0 ? `${at}: не проверить его ворктри` : `${at}: у него свои ворктри (${sub.worktrees})`;
  }
  return null;
}

/**
 * Refuses a worktree whose removal could lose anything: work in it, files git would delete with it,
 * commits on no branch, a process or an environment using it, a factory run still open. Submodules
 * pass only for a forced removal (`forced`), and only when each of them could lose nothing either.
 */
export function assertWorktreeRemovable(check: WorktreeCheck, forced = false): void {
  const refuse = (why: string) => new GuardRefusal(why);
  if (check.locked) throw refuse("Ворктри заблокирована");
  if (check.dirty !== 0) throw refuse(check.dirty < 0 ? "git не показал статус" : "Есть незакоммиченные изменения");
  if (check.operation !== null) throw refuse(`Не закончен ${check.operation}`);
  if (check.submodules && !forced) throw refuse("Внутри подмодули: без --force git такую не удалит");
  if (!check.submodules && forced) throw refuse("Подмодулей нет: --force не нужен");
  const sub = check.submodules ? submoduleProblem(check.submoduleChecks) : null;
  if (sub !== null) throw refuse(sub);
  if (check.ignoredUnique === null) throw refuse("Не удалось проверить игнорируемые файлы");
  if (check.ignoredUnique.length > 0) throw refuse(`git удалит игнорируемые файлы, которых больше нигде нет: ${check.ignoredUnique.slice(0, 3).join(", ")}`);
  if (check.processes !== 0) throw refuse(check.processes < 0 ? "Не видно, работает ли в ней процесс" : "Внутри работает процесс");
  if (check.inBbEnvironment) throw refuse("Её держит окружение bb");
  if (check.branch === null && check.remoteContains.length === 0) throw refuse("HEAD без ветки и не на GitHub: коммиты пропадут");
  if (check.runStatus !== undefined && (check.runStatus === null || !CLOSED_RUN.has(check.runStatus)))
    throw refuse(`Прогон фабрики не закрыт (${check.runStatus ?? "нет record.json"})`);
}

/** Refuses removing named volumes that are not the stand's own: each must carry the containers' common stand prefix. */
export function assertActionScope(action: Action, layout: Layout): void {
  if (action.kind !== "containers") return;
  if (action.names.length === 0 && action.volumes.length === 0) throw new GuardRefusal("Нечего удалять: ни контейнеров, ни томов");
  if (action.volumes.length === 0) return;
  // Without containers, the volumes themselves must all name one stand.
  const owners = action.names.length > 0 ? action.names : action.volumes;
  const prefixes = new Set(owners.map((name) => standOf(name, layout) ?? ""));
  const [prefix] = [...prefixes];
  if (prefixes.size !== 1 || !prefix) throw new GuardRefusal(`Тома удаляются только вместе со своим стендом: ${action.volumes.join(", ")}`);
  for (const volume of action.volumes)
    if (standOf(volume, layout) !== prefix) throw new GuardRefusal(`Том ${volume} не принадлежит стенду ${prefix}`);
}

const CACHE_COMMANDS: Record<Extract<Action, { kind: "cache" }>["id"], string[]> = {
  uv: ["uv", "cache", "clean"],
  npm: ["npm", "cache", "clean", "--force"],
  pnpm: ["pnpm", "store", "prune"],
  yarn: ["yarn", "cache", "clean"],
  pip: ["python3", "-m", "pip", "cache", "purge"],
  go: ["go", "clean", "-cache"],
  brew: ["brew", "cleanup", "--prune=all"],
};

/** The only commands a cleanup runs for an action, in order. */
export function commandsFor(action: Action): string[][] {
  switch (action.kind) {
    case "worktree":
      // No --force: git then refuses a worktree with changes or untracked files. The branch stays.
      return [["git", "-C", action.repo, "worktree", "remove", action.path]];
    case "worktree-submodules":
      // One --force skips git's own checks, so assertWorktreeRemovable has made them, submodules included.
      return [["git", "-C", action.repo, "worktree", "remove", "--force", action.path]];
    case "worktree-prune":
      return [["git", "-C", action.repo, "worktree", "prune"]];
    case "containers":
      // -v takes the containers' anonymous volumes along; named ones go one by one, refused while in use.
      return [
        ...action.names.map((name) => ["docker", "rm", "-v", name]),
        ...action.volumes.map((name) => ["docker", "volume", "rm", name]),
      ];
    case "volume":
      return [["docker", "volume", "rm", action.name]];
    case "image":
      return [["docker", "rmi", action.id]];
    case "docker-builder":
      // -a: every unused layer, not only dangling ones; the filter keeps what was used in the last 7 days.
      return [["docker", "builder", "prune", "-a", "-f", "--filter", "until=168h"]];
    case "docker-dangling":
      // Without -a: only images with no tag. -f skips the prompt.
      return [["docker", "image", "prune", "-f"]];
    case "cache":
      return [CACHE_COMMANDS[action.id]];
  }
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/;
const IMAGE = /^sha256:[0-9a-f]{64}$/;
const same = (a: string[], b: string[]) => a.length === b.length && a.every((part, index) => part === b[index]);

/** Refuses any command that is not one of the fixed shapes above; --force only for the worktree `action` names. */
export function assertAllowedCommand(argv: string[], action: Action): void {
  const refuse = () => new GuardRefusal(`Команда не из списка разрешённых: ${argv.join(" ")}`);
  const [bin, ...args] = argv;
  if (Object.values(CACHE_COMMANDS).some((allowed) => same(argv, allowed))) return;
  if (bin === "git") {
    const [flag, repo, verb, sub, path, ...rest] = args;
    if (flag !== "-C" || repo === undefined || verb !== "worktree") throw refuse();
    assertCleanPath(repo);
    if (sub === "prune" && path === undefined) return;
    if (sub === "remove" && path !== undefined && path !== "--force" && rest.length === 0) {
      assertCleanPath(path);
      return;
    }
    if (
      sub === "remove" &&
      path === "--force" &&
      rest.length === 1 &&
      action.kind === "worktree-submodules" &&
      repo === action.repo &&
      rest[0] === action.path
    ) {
      assertCleanPath(rest[0]);
      return;
    }
    throw refuse();
  }
  if (bin === "docker") {
    const last = args[args.length - 1] ?? "";
    if (args.length === 3 && args[0] === "rm" && args[1] === "-v" && NAME.test(last)) return;
    if (args.length === 3 && args[0] === "volume" && args[1] === "rm" && NAME.test(last)) return;
    if (args.length === 2 && args[0] === "rmi" && IMAGE.test(last)) return;
    if (same(args, ["builder", "prune", "-a", "-f", "--filter", "until=168h"])) return;
    if (same(args, ["image", "prune", "-f"])) return;
  }
  throw refuse();
}
