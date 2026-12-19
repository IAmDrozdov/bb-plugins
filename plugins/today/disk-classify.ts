// Facts the host read → items in four groups, each with its reasons. See README, «Что очистка может удалить».
import { CLOSED_RUN, submoduleProblem, type SubmoduleCheck } from "./disk-guard";
import type { Action, Area, DiskItem, Group, Layout } from "./disk-model";

/** A worktree must sit untouched this long before it counts as safe; a stopped stand too. */
export const IDLE_DAYS = 7;
const DAY_MS = 86_400_000;
/** Factory run statuses that mean the run is still going. */
const OPEN_RUN = new Set(["intake", "in_progress", "reviewing"]);
const BASE_BRANCHES = new Set(["main", "master", "develop", "dev"]);
/** `origin/main` names one of them, in any case. */
const isBase = (ref: string) => BASE_BRANCHES.has(ref.replace(/^[^/]+\//, "").toLowerCase());

export interface PrFact {
  number: number;
  url: string;
  state: "MERGED" | "OPEN" | "CLOSED";
  headOid: string;
}
export interface FactoryFact {
  root: string;
  key: string;
  /** record.json status; null when the run has no readable record. */
  status: string | null;
}
export interface WorktreeFact {
  repo: string;
  path: string;
  exists: boolean;
  bytes: number;
  head: string | null;
  branch: string | null;
  locked: boolean;
  /** Lines of `git status --porcelain --untracked-files=all`; -1 when git could not say. */
  dirty: number;
  /** A merge, rebase, cherry-pick, revert or bisect left half done. */
  operation: string | null;
  /** Submodules are checked out inside: git removes such a worktree only with --force. */
  submodules: boolean;
  /** Each submodule repository --force would take along; null when unreadable. */
  submoduleChecks: SubmoduleCheck[] | null;
  /** Remote branches that contain HEAD, such as `origin/main`. */
  remoteContains: string[];
  /** The newest PR of the branch; null when there is none. */
  pr: PrFact | null;
  /** False when gh could not be asked: whether a PR exists is unknown. */
  prKnown: boolean;
  /** Ignored files that neither rebuild (node_modules, .venv…) nor equal the main checkout's copy; null when git could not list them. */
  ignoredUnique: string[] | null;
  lastActivity: number;
  /** Processes whose working folder is inside; -1 when lsof could not say. */
  processes: number;
  inBbEnvironment: boolean;
  factory: FactoryFact | null;
}
export interface ContainerFact {
  name: string;
  state: string;
  /** When it stopped; null while it runs, when it never ran, or when Docker does not say. */
  finishedAt: number | null;
  /** Named volumes it mounts; anonymous ones go with `docker rm -v`. For a stand, only those with its prefix. */
  namedVolumes: string[];
  /** Bytes of every volume it mounts. */
  bytes: number;
}
export interface StandFact {
  /** `task101`: the prefix of the stand's container names. */
  key: string;
  containers: ContainerFact[];
  /** Named volumes with the stand's prefix that no container mounts. */
  looseVolumes: { name: string; bytes: number }[];
  /** The factory run of the stand's key; `listed` is false when its stand.json does not name the containers. */
  run: (FactoryFact & { prs: { url: string; state: PrFact["state"] | null }[]; listed: boolean }) | null;
}
export interface DockerFact {
  available: boolean;
  stands: StandFact[];
  /** Stopped or running containers that no stand claims. */
  others: ContainerFact[];
  orphanVolumes: { name: string; bytes: number }[];
  images: { id: string; tags: string[]; bytes: number; containers: number }[];
  buildCache: number;
}
export interface CacheFact {
  id: "uv" | "npm" | "pnpm" | "yarn" | "pip" | "go" | "brew" | "playwright" | "puppeteer" | "huggingface" | "grype";
  path: string;
  bytes: number;
  /** The tool's own command is on this machine. */
  available: boolean;
  /** Processes of the tool running now, which hold its cache lock; uv only. */
  busy?: number;
}
export interface ProtectedFact {
  id: string;
  title: string;
  path: string;
  bytes: number;
}
export interface Facts {
  worktrees: WorktreeFact[];
  docker: DockerFact;
  caches: CacheFact[];
  protected: ProtectedFact[];
}

const plural = (n: number, one: string, few: string, many: string) => {
  const tens = n % 100;
  const ones = n % 10;
  if (tens >= 11 && tens <= 14) return `${n} ${many}`;
  if (ones === 1) return `${n} ${one}`;
  if (ones >= 2 && ones <= 4) return `${n} ${few}`;
  return `${n} ${many}`;
};
const days = (n: number) => plural(n, "день", "дня", "дней");
const tilde = (path: string, home: string) => (path.startsWith(home + "/") ? `~${path.slice(home.length)}` : path);

function item(fields: Omit<DiskItem, "action" | "fingerprint"> & { action?: Action | null; fingerprint?: string }): DiskItem {
  return { ...fields, action: fields.group === "keep" || fields.group === "protected" ? null : (fields.action ?? null), fingerprint: fields.fingerprint ?? "" };
}

/** The chart row a worktree counts toward. */
export function worktreeArea(path: string, layout: Layout): { id: string; title: string } {
  const parts = path.split("/");
  const factory = parts[parts.indexOf(layout.runsFolder) - 1];
  if (factory) return { id: `wt:${factory}`, title: `Ворктри ${factory}` };
  if (path.includes("/.claude/worktrees/")) return { id: "wt:claude", title: "Ворктри Claude Code" };
  if (path.includes("/.cursor/worktrees/")) return { id: "wt:cursor", title: "Ворктри Cursor" };
  // Not below a hidden folder: those are some tool's own.
  const folder = path.includes("/.") ? undefined : /\/([^/]+)\/worktrees\//.exec(path)?.[1];
  if (folder) return { id: `wt:${folder}`, title: `Ворктри ${folder}` };
  return { id: "wt:other", title: "Другие ворктри" };
}

export function classifyWorktree(fact: WorktreeFact, now: number, home: string, layout: Layout): DiskItem {
  const area = worktreeArea(fact.path, layout);
  // The repository first: the same branch name often lives in several repositories.
  const repoName = fact.repo.split("/").pop() ?? fact.repo;
  const name = fact.factory ? `${fact.factory.key} · ${fact.path.split("/").pop()}` : `${repoName} · ${fact.branch ?? fact.path.split("/").pop() ?? fact.path}`;
  const base = { id: `wt:${fact.path}`, category: "worktree" as const, area: area.id, title: name, detail: tilde(fact.path, home), bytes: fact.bytes };

  const keep: string[] = [];
  if (fact.locked) keep.push("Ворктри заблокирована (git worktree lock)");
  if (fact.dirty > 0) keep.push(`Есть незакоммиченные изменения: ${plural(fact.dirty, "файл", "файла", "файлов")}`);
  if (fact.dirty < 0) keep.push("git не смог показать статус");
  if (fact.operation) keep.push(`Не закончен ${fact.operation}`);
  const subProblem = fact.submodules ? submoduleProblem(fact.submoduleChecks) : null;
  if (subProblem !== null) keep.push(`${subProblem}. С подмодулями ворктри удаляется только через --force, поэтому всё в них должно быть сохранено`);
  if (fact.processes > 0) keep.push(`Внутри работает процесс (${fact.processes})`);
  if (fact.processes < 0) keep.push("lsof не ответил: не видно, работает ли в ней процесс");
  if (fact.inBbEnvironment) keep.push("Её держит окружение bb");
  if (fact.factory && fact.factory.status === null) keep.push("У прогона фабрики нет record.json: не знаю, закрыт ли он");
  else if (fact.factory?.status && !CLOSED_RUN.has(fact.factory.status)) keep.push(`Прогон фабрики не закрыт (record.json: ${fact.factory.status})`);
  if (fact.ignoredUnique === null) keep.push("git не показал игнорируемые файлы: не проверить, что удалится вместе с папкой");
  else if (fact.ignoredUnique.length > 0)
    keep.push(
      `git удалит вместе с папкой игнорируемые файлы, которых нет в основной: ${fact.ignoredUnique.slice(0, 3).join(", ")}${fact.ignoredUnique.length > 3 ? "…" : ""}`,
    );
  if (fact.head === null) keep.push("Не удалось прочитать HEAD");
  const onRemote = fact.remoteContains.length > 0;
  if (fact.branch === null && !onRemote) keep.push("HEAD без ветки и не виден на GitHub: коммиты пропадут");
  if (keep.length > 0) return item({ ...base, group: "keep", reasons: keep });

  const prMerged = fact.pr?.state === "MERGED" && fact.pr.headOid === fact.head;
  const inBase = fact.remoteContains.some(isBase);
  const ask: string[] = [];
  const safe: string[] = [];
  if (prMerged) safe.push(`PR #${fact.pr!.number} слит, HEAD совпадает с ним`);
  else if (!fact.prKnown) ask.push("gh не ответил: не проверить, слит ли PR");
  else if (fact.pr?.state === "MERGED") ask.push(`PR #${fact.pr.number} слит, но в ворктри есть коммиты после него`);
  else if (fact.pr?.state === "OPEN") ask.push(`PR #${fact.pr.number} ещё открыт`);
  else if (fact.pr?.state === "CLOSED") ask.push(`PR #${fact.pr.number} закрыт без слияния`);
  else if (inBase) ask.push(`PR не найден, но коммит уже в ${fact.remoteContains.find(isBase)}`);
  else if (onRemote) ask.push("Ветка на GitHub, но PR не найден");
  else ask.push("Коммитов нет на GitHub и PR не найден; ветка останется локально");
  const idle = Math.floor((now - fact.lastActivity) / DAY_MS);
  if (idle < IDLE_DAYS) ask.push(`Работали ${idle === 0 ? "сегодня" : `${days(idle)} назад`}, нужно ${days(IDLE_DAYS)} тишины`);
  safe.push("Изменений нет", `Не трогали ${days(idle)}`);
  const subs = fact.submodules ? (fact.submoduleChecks ?? []) : [];
  if (subs.length > 0) {
    const note = `Подмодули (${subs.length}) проверены: без изменений, своих файлов, stash, веток и тегов, все коммиты на GitHub. Удаляется через --force`;
    safe.push(note);
    if (ask.length > 0) ask.push(note);
  }

  const action: Action = { kind: subs.length > 0 ? "worktree-submodules" : "worktree", repo: fact.repo, path: fact.path, head: fact.head! };
  // A submodule that moves since the scan changes the fingerprint, so the removal is refused.
  const fingerprint = [`${fact.head}|${fact.branch ?? ""}`, ...subs.map((sub) => `${sub.name}@${sub.head}`)].join("|");
  return item({ ...base, group: ask.length > 0 ? "ask" : "safe", reasons: ask.length > 0 ? ask : safe, action, fingerprint });
}

/** Records of worktrees whose folder is gone, one item per repository. */
export function classifyPrunable(repo: string, paths: string[], home: string): DiskItem {
  const sorted = [...paths].sort();
  // A folder on a drive that is not mounted looks gone too; its record is worth a look first.
  const away = sorted.filter((path) => !path.startsWith(home + "/") || path.startsWith("/Volumes/"));
  const count = sorted.length;
  return item({
    id: `prune:${repo}`,
    category: "worktree",
    area: "wt:other",
    title: `Записи без папок · ${repo.split("/").pop()}`,
    detail: tilde(repo, home),
    bytes: 0,
    group: away.length > 0 ? "ask" : "safe",
    reasons: [
      ...(away.length > 0 ? [`Папка вне домашней, может быть на отключённом диске: ${away.slice(0, 2).map((path) => tilde(path, home)).join(", ")}`] : []),
      `${plural(count, "запись", "записи", "записей")} в git ведут в удалённые папки; git worktree prune убирает только записи`,
    ],
    action: { kind: "worktree-prune", repo },
    fingerprint: sorted.join("\n"),
  });
}

/** Days since the last of them stopped; null when there are none, NaN when one never says. */
function stopped(containers: ContainerFact[], now: number) {
  if (containers.length === 0) return null;
  if (containers.some((container) => container.finishedAt === null)) return Number.NaN;
  return Math.floor((now - Math.max(...containers.map((container) => container.finishedAt ?? 0))) / DAY_MS);
}

export function classifyStand(stand: StandFact, now: number): DiskItem {
  const bytes = stand.containers.reduce((sum, c) => sum + c.bytes, 0) + stand.looseVolumes.reduce((sum, v) => sum + v.bytes, 0);
  const names = stand.containers.map((c) => c.name).sort();
  const volumes = [...new Set([...stand.containers.flatMap((c) => c.namedVolumes), ...stand.looseVolumes.map((v) => v.name)])].sort();
  const base = {
    id: `stand:${stand.key}`,
    category: "docker" as const,
    area: "docker:stands",
    title: `Стенд ${stand.key}`,
    detail: [names.length ? `${plural(names.length, "контейнер", "контейнера", "контейнеров")}` : null, volumes.length ? `тома: ${volumes.join(", ")}` : null]
      .filter(Boolean)
      .join(" · "),
    bytes,
  };
  const running = stand.containers.filter((c) => !["exited", "created", "dead"].includes(c.state));
  if (running.length > 0) return item({ ...base, group: "keep", reasons: [`Стенд работает: ${running.map((c) => c.name).join(", ")}`] });

  const ask: string[] = [];
  const safe: string[] = [];
  const run = stand.run;
  const prsDone = run !== null && run.prs.length > 0 && run.prs.every((pr) => pr.state === "MERGED" || pr.state === "CLOSED");
  if (run === null) ask.push("Нет прогона фабрики с этим стендом: не знаю, закрыта ли задача");
  else {
    if (!run.listed && stand.containers.length > 0) ask.push(`stand.json прогона ${run.key} не называет эти контейнеры: стенд узнан только по имени`);
    if (run.status !== null && CLOSED_RUN.has(run.status)) safe.push(`Прогон ${run.key} закрыт (${run.status})`);
    else if (run.status !== null)
      ask.push(`Прогон ${run.key} ${OPEN_RUN.has(run.status) ? "ещё открыт" : "не закрыт"} (record.json: ${run.status})${prsDone ? ", хотя PR слиты или закрыты" : ""}`);
    else if (prsDone) safe.push(`PR задачи ${run.key} слиты или закрыты`);
    else if (run.prs.some((pr) => pr.state === null)) ask.push("gh не ответил: не проверить PR задачи");
    else ask.push(`Задача ${run.key} ещё в работе`);
  }
  const idle = stopped(stand.containers, now);
  if (idle !== null && Number.isNaN(idle)) ask.push("Не видно, когда стенд остановлен");
  else if (idle !== null && idle < IDLE_DAYS) ask.push(`Остановлен ${idle === 0 ? "сегодня" : `${days(idle)} назад`}, нужно ${days(IDLE_DAYS)}`);
  else if (idle !== null) safe.push(`Остановлен ${days(idle)} назад`);
  const action: Action = { kind: "containers", names, volumes };
  return item({ ...base, group: ask.length ? "ask" : "safe", reasons: ask.length ? ask : safe, action, fingerprint: `${names.join(",")}|${volumes.join(",")}` });
}

export function classifyDocker(docker: DockerFact, now: number): DiskItem[] {
  if (!docker.available) return [];
  const items = docker.stands.map((stand) => classifyStand(stand, now));
  for (const container of docker.others) {
    const base = {
      id: `ctr:${container.name}`,
      category: "docker" as const,
      area: "docker:stands",
      title: `Контейнер ${container.name}`,
      detail: container.namedVolumes.length ? `тома останутся: ${container.namedVolumes.join(", ")}` : "",
      bytes: container.bytes,
    };
    if (!["exited", "created", "dead"].includes(container.state)) {
      items.push(item({ ...base, group: "keep", reasons: ["Контейнер работает"] }));
      continue;
    }
    const idle = stopped([container], now);
    items.push(
      item({
        ...base,
        group: "ask",
        reasons: [
          "Не стенд фабрики: владелец неизвестен",
          ...(idle === null || Number.isNaN(idle) ? [] : [`Остановлен ${days(idle)} назад`]),
          ...(container.namedVolumes.length ? ["Именованные тома не удаляются вместе с ним: потом они появятся отдельно"] : []),
        ],
        action: { kind: "containers", names: [container.name], volumes: [] },
        fingerprint: container.name,
      }),
    );
  }
  for (const volume of docker.orphanVolumes)
    items.push(
      item({
        id: `vol:${volume.name}`,
        category: "docker",
        area: "docker:stands",
        title: `Том ${volume.name.length > 24 ? `${volume.name.slice(0, 12)}…` : volume.name}`,
        detail: volume.name,
        bytes: volume.bytes,
        group: "ask",
        reasons: ["Том без контейнера: внутри могут быть данные базы"],
        action: { kind: "volume", name: volume.name },
        fingerprint: volume.name,
      }),
    );
  const dangling = docker.images.filter((image) => image.tags.length === 0 && image.containers === 0);
  if (dangling.length > 0)
    items.push(
      item({
        id: "docker:dangling",
        category: "docker",
        area: "docker:images",
        title: "Образы без тега",
        detail: plural(dangling.length, "образ", "образа", "образов"),
        bytes: dangling.reduce((sum, image) => sum + image.bytes, 0),
        group: "safe",
        reasons: ["Старые слои пересобранных образов, ни один контейнер их не использует"],
        action: { kind: "docker-dangling" },
        fingerprint: "dangling",
      }),
    );
  for (const image of docker.images) {
    if (image.tags.length === 0 && image.containers === 0) continue;
    const base = { id: `img:${image.id}`, category: "docker" as const, area: "docker:images", title: image.tags[0] ?? image.id.slice(7, 19), detail: image.tags.slice(1).join(", "), bytes: image.bytes };
    if (image.containers > 0) items.push(item({ ...base, group: "keep", reasons: [`Используется: ${plural(image.containers, "контейнер", "контейнера", "контейнеров")}`] }));
    else
      items.push(
        item({
          ...base,
          group: "ask",
          reasons: ["Ни один контейнер не использует; скачается или соберётся заново"],
          action: { kind: "image", id: image.id },
          fingerprint: image.id,
        }),
      );
  }
  if (docker.buildCache > 0)
    items.push(
      item({
        id: "docker:builder",
        category: "docker",
        area: "docker:builder",
        title: "Кэш сборки Docker",
        detail: "не использовался 7 дней",
        bytes: docker.buildCache,
        group: "safe",
        reasons: ["Слои сборок, которыми не пользовались 7 дней: следующая сборка соберёт их заново"],
        action: { kind: "docker-builder" },
        fingerprint: "builder",
      }),
    );
  return items;
}

const CACHE_TITLES: Record<CacheFact["id"], string> = {
  uv: "uv — кэш Python-пакетов",
  npm: "npm — кэш",
  pnpm: "pnpm — хранилище",
  yarn: "Yarn — кэш",
  pip: "pip — кэш",
  go: "Go — кэш сборки",
  brew: "Homebrew — загрузки",
  playwright: "Браузеры Playwright",
  puppeteer: "Браузеры Puppeteer",
  huggingface: "Модели Hugging Face",
  grype: "grype — база уязвимостей",
};
const PACKAGE_CACHES = new Set(["uv", "npm", "pnpm", "yarn", "pip", "go"]);

export function classifyCache(cache: CacheFact, home: string): DiskItem {
  const base = { id: `cache:${cache.id}`, category: "cache" as const, area: `cache:${cache.id}`, title: CACHE_TITLES[cache.id], detail: tilde(cache.path, home), bytes: cache.bytes };
  const action = cache.id in { uv: 1, npm: 1, pnpm: 1, yarn: 1, pip: 1, go: 1, brew: 1 } ? ({ kind: "cache", id: cache.id } as Action) : null;
  if (action === null) return item({ ...base, group: "keep", reasons: ["У этой папки нет штатной команды очистки; кнопка её не трогает"] });
  if (!cache.available) return item({ ...base, group: "keep", reasons: [`Команды ${cache.id} нет на этой машине`] });
  if ((cache.busy ?? 0) > 0)
    return item({
      ...base,
      group: "keep",
      reasons: [`Сейчас работают процессы ${cache.id} (${cache.busy}), например стенд: кэш занят, очистка не дождётся. Остановите их и обновите скан`],
    });
  if (PACKAGE_CACHES.has(cache.id))
    return item({
      ...base,
      group: "safe",
      reasons: [
        "Кэш пакетов: скачается заново, следующая установка будет медленнее",
        ...(cache.id === "uv" ? ["Освободится меньше показанного: .venv на macOS — клоны файлов кэша и делят с ним место"] : []),
        ...(cache.id === "pnpm" ? ["pnpm store prune убирает только пакеты, на которые не ссылается ни один проект: освободится, может быть, мало"] : []),
      ],
      action,
      fingerprint: cache.id,
    });
  return item({ ...base, group: "ask", reasons: ["brew cleanup ещё и удаляет старые версии формул"], action, fingerprint: cache.id });
}

export function classify(facts: Facts, prunable: Map<string, string[]>, now: number, home: string, layout: Layout): DiskItem[] {
  return [
    ...facts.protected.map((fact) =>
      item({ id: `protected:${fact.id}`, category: "protected", area: `protected:${fact.id}`, title: fact.title, detail: tilde(fact.path, home), bytes: fact.bytes, group: "protected", reasons: ["Содержимое сессий и телеметрия: кнопка не может это выбрать"] }),
    ),
    ...facts.worktrees.filter((fact) => fact.exists).map((fact) => classifyWorktree(fact, now, home, layout)),
    ...[...prunable].map(([repo, paths]) => classifyPrunable(repo, paths, home)),
    ...classifyDocker(facts.docker, now),
    ...facts.caches.filter((cache) => cache.bytes > 0).map((cache) => classifyCache(cache, home)),
  ];
}

const AREA_TITLES: Record<string, string> = { "docker:stands": "Docker: стенды и тома", "docker:images": "Docker-образы", "docker:builder": "Кэш сборки Docker" };

/** The «кто что занимает» rows: items summed per area and group, the largest first. */
export function areasOf(items: DiskItem[], protectedTitles: Map<string, string>, layout: Layout): Area[] {
  const areas = new Map<string, Area>();
  for (const entry of items) {
    let area = areas.get(entry.area);
    if (area === undefined) {
      const title =
        AREA_TITLES[entry.area] ??
        protectedTitles.get(entry.area) ??
        (entry.category === "worktree" ? worktreeArea(entry.detail, layout).title : entry.category === "cache" ? entry.title : entry.title);
      area = { id: entry.area, title, category: entry.category, safe: 0, ask: 0, keep: 0, protected: 0 };
      areas.set(entry.area, area);
    }
    area[entry.group satisfies Group] += entry.bytes;
  }
  return [...areas.values()].sort((a, b) => b.safe + b.ask + b.keep + b.protected - (a.safe + a.ask + a.keep + a.protected));
}
