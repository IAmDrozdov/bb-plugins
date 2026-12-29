// Dashboard backend: the day's todos, report drafts, the user's open pull requests, token usage, processes and the disk.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { experimental_execHostFile } from "@get-bb/plugin-sdk/process";
import { z } from "zod";
import { localDay } from "./day";
import { DEFAULT_FIX_PROJECTS, fixProjects } from "./fix-projects";
import { createFixes, prFixSchema } from "./fixes";
import { createHiddenRepos } from "./hidden-repos";
import { fetchPullRequests, pullRequestSchema, type Exec, type Found } from "./pull-requests";
import { createReport, permissionModeSchema, reportSchema } from "./reports";
import { createTodos, todoSchema } from "./todos";
import { createDisk, diskViewSchema, type DiskDeps } from "./disk";
import { layoutSchema } from "./disk-model";
import { folderSchema, hostContract } from "./host-contract";
import { createOptimize, optimizeRpc } from "./optimize";
import { createSystem, systemViewInputSchema, systemViewSchema } from "./system";
import { createUsage, heatViewSchema, scopeSchema, usageViewSchema, type SecondAccount, type ThreadInfo } from "./usage";
import { providerSchema, SECOND, type Provider } from "./usage-parse";

export type { PrFix } from "./fixes";
export type { PullRequest } from "./pull-requests";
export type { ReportRun } from "./reports";
export type { Todo } from "./todos";
export type { HeatView, Scope, UsageEntity, UsageView } from "./usage";
export type { DiskView } from "./disk";
export type { SystemNode, SystemView } from "./system";
export type { OptimizeState } from "./optimize";
export type { Provider } from "./usage-parse";

const pullRequestsSchema = z.object({
  prs: z.array(pullRequestSchema),
  /** How many results the search has; `prs` holds at most the first 50. */
  total: z.number(),
  /** When the list was read from GitHub; null before the first successful read. */
  fetchedAt: z.number().nullable(),
  error: z.string().nullable(),
  /** `owner/name` of the repositories the user hid from the list; the page filters by it. */
  hiddenRepos: z.array(z.string()),
  /** The repair thread of each pull request that has one. */
  fixes: z.array(prFixSchema),
  /** The name of the bb project a repair runs in, by `owner/name`; a repository without one is absent. */
  fixProjects: z.record(z.string(), z.string()),
});
export type PullRequests = z.infer<typeof pullRequestsSchema>;
/** What a read of GitHub yields, before what bb knows is attached. */
type PullRequestsRead = Omit<PullRequests, "hiddenRepos" | "fixes" | "fixProjects">;

/** A YYYY-MM-DD day to show or write to; null is today. */
const daySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable();

export const rpcContract = defineRpcContract({
  todos_list: {
    input: z.object({ day: daySchema }),
    output: z.object({ today: z.string(), day: z.string(), todos: z.array(todoSchema) }),
  },
  todos_add: { input: z.object({ title: z.string().trim().min(1).max(200), day: daySchema }), output: todoSchema },
  todos_set_done: { input: z.object({ id: z.string(), done: z.boolean(), day: daySchema }), output: todoSchema },
  todos_remove: { input: z.object({ id: z.string() }), output: z.object({ removed: z.boolean() }) },
  standup_get: { input: z.null(), output: z.object({ standup: reportSchema.nullable() }) },
  standup_run: { input: z.object({ restart: z.boolean() }), output: z.object({ standup: reportSchema }) },
  /** `title` names the tab; null while the second report is not set up. */
  second_report_get: { input: z.null(), output: z.object({ title: z.string().nullable(), report: reportSchema.nullable() }) },
  second_report_run: { input: z.object({ restart: z.boolean() }), output: z.object({ report: reportSchema }) },
  prs_list: { input: z.object({ refresh: z.boolean() }), output: pullRequestsSchema },
  prs_set_repo_hidden: {
    input: z.object({ repo: z.string().min(1).max(200), hidden: z.boolean() }),
    output: z.object({ hiddenRepos: z.array(z.string()) }),
  },
  prs_fix: { input: z.object({ url: z.string().min(1).max(500) }), output: z.object({ fix: prFixSchema }) },
  usage_view: { input: z.object({ provider: scopeSchema, to: daySchema }), output: usageViewSchema },
  usage_heat: { input: z.object({ provider: scopeSchema }), output: heatViewSchema },
  usage_refresh: { input: z.null(), output: z.object({ started: z.boolean() }) },
  disk_view: { input: z.null(), output: diskViewSchema },
  disk_refresh: { input: z.null(), output: z.object({ started: z.boolean() }) },
  disk_clean: {
    /** `scannedAt` names the scan the user chose from; a newer one refuses the request. */
    input: z.object({ ids: z.array(z.string().min(1).max(5000)).min(1).max(500), scannedAt: z.number() }),
    output: z.object({ started: z.boolean() }),
  },
  system_view: { input: systemViewInputSchema, output: systemViewSchema },
  ...optimizeRpc,
});

/** Realtime channels the page refetches on. */
export const TODOS_CHANGED = "todos-changed";
export const STANDUP_CHANGED = "standup-changed";
export const SECOND_REPORT_CHANGED = "second-report-changed";
export const PRS_CHANGED = "prs-changed";
export const USAGE_CHANGED = "usage-changed";
export const DISK_CHANGED = "disk-changed";

// The reports and the PR repair rely on Claude Code skills and hooks.
const PROVIDER = "claude-code";
const PRS_FRESH_MS = 2 * 60_000;

/** The second Claude Code account's config folder as set; null when unset. Throws when malformed. */
function secondClaudeDir(value: string): string | null {
  const dir = value.trim().replace(/(.)\/+$/, "$1");
  if (dir === "") return null;
  if (!folderSchema.safeParse(dir).success)
    throw new Error("Папка второго аккаунта Claude Code в настройках — полный путь или путь от «~/».");
  return dir;
}

/** What the token usage reads from bb and this machine. */
function usageSources(
  bb: BbPluginApi,
  read: () => Promise<{ secondClaudeDir: string; secondClaudeTitle: string; secondClaudeProvider: string }>,
) {
  let client: ReturnType<typeof bb.hosts.experimental_client<typeof hostContract>> | null = null;
  const host = async () => {
    const { primaryHostId } = await bb.sdk.system.config();
    if (primaryHostId === null) throw new Error("У сервера bb нет своей машины, логи сессий читать негде.");
    client ??= bb.hosts.experimental_client({ contract: hostContract });
    return { client, hostId: primaryHostId };
  };
  async function second(): Promise<SecondAccount | null> {
    const values = await read();
    const dir = secondClaudeDir(values.secondClaudeDir);
    if (dir === null) return null;
    return { dir, title: values.secondClaudeTitle.trim() || "Claude Code 2", providerId: values.secondClaudeProvider.trim() || null };
  }
  const resources = (pluginId: string) =>
    bb.sdk.plugins
      .callRpc({
        pluginId,
        method: "provider-usage.v1.listResources",
        input: {},
        outputSchema: z.object({ resources: z.array(z.object({ id: z.string(), providerId: z.string().optional() }).passthrough()) }),
      })
      .then((listed) => listed.resources);
  /** The plugin and resource reporting a provider's usage; the second account's is found by its bb provider. */
  async function sourceOf(provider: Provider): Promise<{ pluginId: string; resourceId: string } | null> {
    if (provider !== SECOND) {
      const pluginId = `provider-${provider}`;
      const resource = (await resources(pluginId))[0];
      return resource === undefined ? null : { pluginId, resourceId: resource.id };
    }
    const providerId = (await second())?.providerId;
    if (!providerId) return null;
    for (const { pluginId } of await bb.sdk.plugins.experimental_discoverRpc({ method: "provider-usage.v1.listResources" })) {
      // One source failing does not hide the others.
      const resource = (await resources(pluginId).catch(() => [])).find((candidate) => candidate.providerId === providerId);
      if (resource !== undefined) return { pluginId, resourceId: resource.id };
    }
    return null;
  }
  const usageWindow = z.object({
    usage: z
      .object({
        windows: z
          .array(z.object({ kind: z.string(), usedPercent: z.number().nullable(), resetsAt: z.string().nullable(), model: z.string().nullable().optional() }))
          .optional(),
      })
      .passthrough(),
  });
  return {
    second,
    host: {
      async files(since: number, second: { dir: string; since: number } | null) {
        const { client, hostId } = await host();
        return (await client.call("usage_files", { since, second }, { hostId })).files;
      },
      async read(files: { path: string; provider: Provider; sessionId: string; offset: number; carry: string }[], second: string | null) {
        const { client, hostId } = await host();
        // A batch of fresh logs can take longer than the default 30 s.
        return client.call("usage_read", { files, second }, { hostId, timeoutMs: 10 * 60_000 });
      },
      async names() {
        const { client, hostId } = await host();
        return client.call("usage_names", {}, { hostId });
      },
    },
    async threads(): Promise<ThreadInfo[]> {
      const found: ThreadInfo[] = [];
      for (const archived of [false, true]) {
        for (let offset = 0; ; offset += 100) {
          const page = await bb.sdk.threads.list({ includeHidden: true, archived, limit: 100, offset });
          for (const thread of page)
            found.push({
              id: thread.id,
              projectId: thread.projectId,
              title: thread.title,
              parentThreadId: thread.parentThreadId,
              visibility: thread.visibility,
              originKind: thread.originKind,
              originPluginId: thread.originPluginId,
              providerId: thread.providerId,
              updatedAt: thread.updatedAt,
            });
          if (page.length < 100) break;
        }
      }
      return found;
    },
    async projects() {
      return (await bb.sdk.projects.list({ includePersonal: true })).map(({ id, name, kind, sources }) => ({
        id,
        // bb's own name for threads started without a project.
        name: kind === "personal" ? "Без проекта" : name,
        paths: sources.flatMap((source) => (source.path ? [source.path] : [])),
      }));
    },
    async identities(threadId: string) {
      const ids = new Set<string>();
      for (let afterSeq = 0; ; ) {
        const page = await bb.sdk.threads.events.list({ threadId, types: ["thread/identity"], afterSeq, limit: 100 });
        for (const event of page)
          if ("providerThreadId" in event.data && typeof event.data.providerThreadId === "string")
            ids.add(event.data.providerThreadId);
        const last = page[page.length - 1];
        if (page.length < 100 || last === undefined || last.seq <= afterSeq) break;
        afterSeq = last.seq;
      }
      return [...ids];
    },
    async limit(provider: Provider) {
      const source = await sourceOf(provider);
      if (source === null) return null;
      const { usage } = await bb.sdk.plugins.callRpc({
        pluginId: source.pluginId,
        method: "provider-usage.v1.getResource",
        input: { resourceId: source.resourceId, refresh: true },
        outputSchema: usageWindow,
      });
      const weekly = usage.windows?.find((window) => window.kind === "weekly" && !window.model);
      if (weekly === undefined || weekly.usedPercent === null || weekly.resetsAt === null) return null;
      const resetsAt = Date.parse(weekly.resetsAt);
      return Number.isFinite(resetsAt) ? { usedPercent: weekly.usedPercent, resetsAt } : null;
    },
  };
}

const listed = (text: string) =>
  text
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean);

/** What the «Диск» card asks of the machine and of bb. */
function diskSources(
  bb: BbPluginApi,
  read: () => Promise<{ diskRoots: string; diskRunsFolder: string; diskStandPrefixes: string; diskArchive: string; secondClaudeDir: string }>,
) {
  let client: ReturnType<typeof bb.hosts.experimental_client<typeof hostContract>> | null = null;
  const host = async () => {
    const { primaryHostId } = await bb.sdk.system.config();
    if (primaryHostId === null) throw new Error("У сервера bb нет своей машины, диск смотреть негде.");
    client ??= bb.hosts.experimental_client({ contract: hostContract });
    return { client, hostId: primaryHostId };
  };
  const MINUTE = 60_000;
  return {
    host: {
      async scan(input: Parameters<DiskDeps["host"]["scan"]>[0]) {
        const { client, hostId } = await host();
        return client.call("disk_scan", input, { hostId, timeoutMs: 30 * MINUTE });
      },
      async clean(input: Parameters<DiskDeps["host"]["clean"]>[0]) {
        const { client, hostId } = await host();
        return client.call("disk_clean", input, { hostId, timeoutMs: 90 * MINUTE });
      },
      async archive(input: Parameters<DiskDeps["host"]["archive"]>[0]) {
        const { client, hostId } = await host();
        return client.call("disk_archive", input, { hostId, timeoutMs: 30 * MINUTE });
      },
    },
    /** As typed in the setting; the machine expands `~`. */
    async roots() {
      return listed((await read()).diskRoots);
    },
    async layout() {
      const { diskRunsFolder, diskStandPrefixes, diskArchive } = await read();
      const layout = layoutSchema.safeParse({
        runsFolder: diskRunsFolder.trim(),
        standPrefixes: listed(diskStandPrefixes.toLowerCase()),
        archive: diskArchive.trim().replace(/(.)\/+$/, "$1"),
      });
      if (!layout.success) throw new Error("Настройки «Диска» неверны: папка прогонов — одно имя без «/», префиксы стендов — латинские буквы через запятую, папка архива — полный путь или путь от «~/».");
      return layout.data;
    },
    async secondClaude() {
      return secondClaudeDir((await read()).secondClaudeDir);
    },
    async inUse() {
      const paths: string[] = [];
      for (let offset = 0; ; offset += 100) {
        const page = await bb.sdk.environments.list({ limit: 100, offset });
        for (const environment of page) {
          if (environment.status === "destroyed") continue;
          if (environment.path) paths.push(environment.path);
          for (const extra of (environment.additionalPaths ?? []) as unknown[]) {
            const path = typeof extra === "string" ? extra : (extra as { path?: unknown } | null)?.path;
            if (typeof path === "string") paths.push(path);
          }
        }
        if (page.length < 100) break;
      }
      return paths;
    },
  };
}

/** Resolves after `ms`, or as soon as `signal` aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const stop = () => {
      clearTimeout(timer);
      done();
    };
    // The listener goes with the timer: the service's signal lives as long as the plugin.
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      done();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

const runGh: Exec = (command, args) =>
  experimental_execHostFile(command, args, { encoding: "utf8", timeout: 20_000, maxBuffer: 4 * 1024 * 1024 });

export function createPlugin(exec: Exec) {
  return async function plugin(bb: BbPluginApi) {
    const settings = bb.settings.define({
      standupProject: {
        type: "project",
        label: "Проект для отчётов",
        description: "Проект bb, в папке которого доступны команды отчётов.",
      },
      standupCommand: { type: "string", label: "Команда стендапа", default: "/standup" },
      secondReportTitle: { type: "string", label: "Название второго отчёта", description: "Так называется его вкладка. Пусто — второго отчёта нет.", default: "" },
      secondReportCommand: { type: "string", label: "Команда второго отчёта", default: "" },
      standupModel: { type: "string", label: "Модель для отчётов", default: "claude-sonnet-5-5" },
      standupReasoningLevel: { type: "string", label: "Уровень рассуждений для отчётов", default: "medium" },
      standupPermissionMode: {
        type: "select",
        label: "Права тредов отчётов",
        options: [...permissionModeSchema.options],
        default: "auto",
      },
      prQuery: {
        type: "string",
        label: "Поиск PR на GitHub",
        description: "Запрос поиска GitHub; @me — аккаунт, под которым вошёл gh.",
        default: "is:pr is:open author:@me archived:false sort:updated-desc",
      },
      fixProjects: {
        type: "string",
        label: "Проекты для починки PR (JSON)",
        description: "Папка проекта bb, его репозитории и команда в начале задания. Формат описан в README плагина.",
        default: JSON.stringify(DEFAULT_FIX_PROJECTS),
      },
      fixModel: { type: "string", label: "Модель для починки PR", default: "claude-opus-5-5" },
      fixReasoningLevel: { type: "string", label: "Уровень рассуждений для починки PR", default: "medium" },
      fixPermissionMode: {
        type: "select",
        label: "Права треда починки PR",
        options: [...permissionModeSchema.options],
        default: "auto",
      },
      diskRoots: {
        type: "string",
        label: "Где искать репозитории для «Диска»",
        description: "Папки через запятую; в них ищутся репозитории с ворктри и папки фабрик.",
        default: "~/work, ~/projects",
      },
      diskRunsFolder: {
        type: "string",
        label: "Папка прогонов фабрики",
        description: "Имя папки, где фабрика агентов держит прогоны: <фабрика>/<имя>/runs/<ключ>. Описание в README плагина.",
        default: "agent_runs",
      },
      diskStandPrefixes: {
        type: "string",
        label: "Префиксы стендов в Docker",
        description: "Через запятую. Контейнер task12-db с префиксом task относится к прогону TASK-12.",
        default: "task",
      },
      diskArchive: {
        type: "string",
        label: "Папка архива транскриптов",
        description: "Перед каждым сканом сюда копируются транскрипты Claude Code, и отсюда ничего не удаляется. Пусто — архива нет.",
        default: "",
      },
      secondClaudeDir: {
        type: "string",
        label: "Папка второго аккаунта Claude Code",
        description: "Его CLAUDE_CONFIG_DIR, полный путь или от «~/». Его токены и лимит — на своей вкладке «Токенов и лимитов». Пусто — вкладки нет.",
        default: "",
      },
      systemHistory: {
        type: "boolean",
        label: "Копить историю нагрузки в фоне",
        description: "Раз в 5 секунд читать список процессов, даже когда «Система» закрыта: открыв её, сразу видно последние 10 минут. История только в памяти. Выключено — она начинается, когда открываете карточку.",
        default: false,
      },
      secondClaudeTitle: { type: "string", label: "Название вкладки второго аккаунта", default: "Claude Code 2" },
      secondClaudeProvider: {
        type: "string",
        label: "Провайдер bb второго аккаунта",
        description: "Id провайдера из `bb provider list`, который работает под этим аккаунтом: его треды и недельный лимит идут на вкладку. Пусто — без них.",
        default: "",
      },
    });

    const today = () => localDay(new Date());
    const pastOrToday = (day: string | null) => {
      const now = today();
      return day === null || day > now ? now : day;
    };
    const todos = await createTodos(bb.storage, {
      today,
      changed: () => bb.realtime.publish(TODOS_CHANGED, null),
      warn: (message) => bb.log.warn(message),
    });

    const secondReportTitle = async () => {
      const { secondReportTitle: title, secondReportCommand: command } = await settings.get();
      return title.trim() === "" || command.trim() === "" ? null : title.trim();
    };
    const reportStart = (command: "standupCommand" | "secondReportCommand") =>
      async () => {
        const values = await settings.get();
        const title = command === "standupCommand" ? "Стендап" : await secondReportTitle();
        if (title === null)
          throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Второй отчёт не настроен: нужны его название и команда." });
        if (typeof values.standupProject !== "string" || values.standupProject === "")
          throw new experimental_PluginRpcRefusal({
            code: "invalid",
            message: "Выберите проект для отчётов в настройках плагина.",
          });
        const { sources } = await bb.sdk.projects.get({ projectId: values.standupProject });
        const source = sources.find((candidate) => candidate.isDefault) ?? sources[0];
        if (source === undefined)
          throw new experimental_PluginRpcRefusal({
            code: "invalid",
            message: "У проекта для отчётов нет папки на этой машине.",
          });
        return {
          title,
          projectId: values.standupProject,
          hostId: source.hostId,
          command: values[command],
          providerId: PROVIDER,
          model: values.standupModel,
          reasoningLevel: values.standupReasoningLevel,
          permissionMode: permissionModeSchema.parse(values.standupPermissionMode),
        };
      };
    const standup = createReport(bb, {
      key: "standup",
      today,
      start: reportStart("standupCommand"),
      changed: () => bb.realtime.publish(STANDUP_CHANGED, null),
    });
    const secondReport = createReport(bb, {
      key: "secondReport",
      today,
      start: reportStart("secondReportCommand"),
      changed: () => bb.realtime.publish(SECOND_REPORT_CHANGED, null),
    });

    const usage = createUsage({
      db: bb.storage.database(),
      kv: bb.storage.kv,
      ...usageSources(bb, () => settings.get()),
      now: () => Date.now(),
      changed: (progress) => bb.realtime.publish(USAGE_CHANGED, progress ?? null),
      warn: (message) => bb.log.warn(message),
    });

    const disk = createDisk({
      db: bb.storage.database(),
      kv: bb.storage.kv,
      ...diskSources(bb, () => settings.get()),
      now: () => Date.now(),
      changed: () => bb.realtime.publish(DISK_CHANGED, null),
      warn: (message) => bb.log.warn(message),
    });

    let systemClient: ReturnType<typeof bb.hosts.experimental_client<typeof hostContract>> | null = null;
    const system = createSystem({
      sample: async (input) => {
        const { primaryHostId } = await bb.sdk.system.config();
        if (primaryHostId === null) throw new Error("У сервера bb нет своей машины, процессы смотреть негде.");
        systemClient ??= bb.hosts.experimental_client({ contract: hostContract });
        return systemClient.call("system_sample", input, { hostId: primaryHostId, timeoutMs: 15_000 });
      },
      background: async () => (await settings.get()).systemHistory,
      now: () => Date.now(),
      wait: (ms) => new Promise((done) => setTimeout(done, ms)),
      warn: (message) => bb.log.warn(message),
    });
    const optimize = createOptimize({
      call: (method, input, outputSchema) => bb.sdk.plugins.callRpc({ pluginId: "running-now", method, input: input as never, outputSchema }),
      snapshot: (options) => system.snapshot(options),
    });
    bb.background.service("system-sampler", { start: (signal) => system.run(signal, sleep) });

    const hiddenRepos = createHiddenRepos(bb.storage.kv, () => bb.realtime.publish(PRS_CHANGED, null));

    let prs: (Found & { fetchedAt: number }) | null = null;
    /** Something changed on GitHub since `prs` was read. */
    let outdated = false;
    let reading: { version: number; result: Promise<PullRequestsRead> } | null = null;
    // Counts what makes a read in flight old: its result is then neither cached nor shared.
    let version = 0;
    settings.onChange((next, previous) => {
      if (next.prQuery === previous.prQuery) return;
      version += 1;
      prs = null;
    });
    function pullRequests(refresh: boolean): Promise<PullRequestsRead> {
      if (!refresh && !outdated && prs !== null && Date.now() - prs.fetchedAt < PRS_FRESH_MS)
        return Promise.resolve({ ...prs, error: null });
      if (reading?.version === version) return reading.result;
      const mine = version;
      const result = (async (): Promise<PullRequestsRead> => {
        try {
          const read = { ...(await fetchPullRequests((await settings.get()).prQuery, exec)), fetchedAt: Date.now() };
          if (mine === version) {
            prs = read;
            outdated = false;
          }
          return { ...read, error: null };
        } catch (error) {
          // The last good list stays on screen beside the error.
          const message = error instanceof Error ? error.message : String(error);
          return { prs: prs?.prs ?? [], total: prs?.total ?? 0, fetchedAt: prs?.fetchedAt ?? null, error: message };
        }
      })();
      const entry = { version: mine, result };
      reading = entry;
      void result.finally(() => {
        if (reading === entry) reading = null;
      });
      return result;
    }

    const fixes = createFixes(bb);
    const prsChanged = () => bb.realtime.publish(PRS_CHANGED, null);
    // Report threads are hidden; the visible ones this plugin starts are repairs.
    const isFix = (thread: { originPluginId: string | null; visibility: string }) =>
      thread.originPluginId === bb.pluginId && thread.visibility === "visible";
    bb.events.on("experimental_thread.settled", ({ thread, outcome }) => {
      if (!isFix(thread)) return;
      if (outcome !== "cancelled") {
        // The repair may have pushed: the list in memory no longer describes the PR.
        version += 1;
        outdated = true;
      }
      prsChanged();
    });
    for (const event of ["thread.active", "thread.unarchived", "interaction.pending"] as const)
      bb.events.on(event, ({ thread }: { thread: Parameters<typeof isFix>[0] }) => {
        if (isFix(thread)) prsChanged();
      });

    /** What bb knows about repairs. Without it the list still shows, only without this part. */
    async function repairs(): Promise<Pick<PullRequests, "fixes" | "fixProjects">> {
      const or = <T>(what: string, read: Promise<T>, fallback: T): Promise<T> =>
        read.catch((error: unknown) => {
          bb.log.warn(`could not read ${what}: ${String(error)}`);
          return fallback;
        });
      const [threads, projects] = await Promise.all([
        or("the repair threads", fixes.list(), []),
        or(
          "the projects for repairs",
          settings.get().then((values) => fixProjects(bb, values.fixProjects)),
          new Map(),
        ),
      ]);
      return { fixes: threads, fixProjects: Object.fromEntries([...projects].map(([repo, { name }]) => [repo, name])) };
    }

    bb.rpc.register(rpcContract, {
      todos_list: async ({ day }) => {
        const now = today();
        const shown = day === null || day > now ? now : day;
        return { today: now, day: shown, todos: todos.list(shown) };
      },
      todos_add: ({ title, day }) => todos.add(title, pastOrToday(day)),
      todos_set_done: async ({ id, done, day }) => {
        const todo = await todos.setDone(id, done, pastOrToday(day));
        if (todo === null)
          throw new experimental_PluginRpcRefusal({ code: "not_found", message: "Этой задачи уже нет." });
        return todo;
      },
      todos_remove: async ({ id }) => ({ removed: await todos.remove(id) }),
      standup_get: async () => ({ standup: await standup.get() }),
      standup_run: async ({ restart }) => ({ standup: await standup.run(restart) }),
      second_report_get: async () => ({ title: await secondReportTitle(), report: await secondReport.get() }),
      second_report_run: async ({ restart }) => ({ report: await secondReport.run(restart) }),
      prs_list: async ({ refresh }) => {
        const [read, hidden, known] = await Promise.all([pullRequests(refresh), hiddenRepos.list(), repairs()]);
        return { ...read, hiddenRepos: hidden, ...known };
      },
      prs_set_repo_hidden: async ({ repo, hidden }) => ({ hiddenRepos: await hiddenRepos.set(repo, hidden) }),
      prs_fix: async ({ url }) => {
        const refuse = (message: string) => new experimental_PluginRpcRefusal({ code: "invalid", message });
        // The list as the page shows it; the agent checks the current state itself.
        const pr = (prs?.prs ?? (await pullRequests(false)).prs).find((candidate) => candidate.url === url);
        if (pr === undefined) throw refuse("Этого PR уже нет в списке. Обновите список.");
        if (!pr.conflicts && pr.checks !== "failing") throw refuse("У этого PR нет ни конфликта, ни упавшего CI.");
        const fix = await fixes.start(pr, async () => {
          const values = await settings.get();
          let projects: Awaited<ReturnType<typeof fixProjects>>;
          try {
            projects = await fixProjects(bb, values.fixProjects);
          } catch (error) {
            throw refuse(error instanceof Error ? error.message : String(error));
          }
          const project = projects.get(pr.repo);
          if (project === undefined)
            throw refuse(`Для ${pr.repo} нет проекта bb. Добавьте его в настройку «Проекты для починки PR».`);
          return {
            project,
            providerId: PROVIDER,
            model: values.fixModel,
            reasoningLevel: values.fixReasoningLevel,
            permissionMode: permissionModeSchema.parse(values.fixPermissionMode),
          };
        });
        prsChanged();
        return { fix };
      },
      usage_view: ({ provider, to }) => usage.view(provider, to),
      usage_heat: ({ provider }) => usage.heat(provider),
      usage_refresh: async () => ({ started: usage.refresh() }),
      system_view: (input) => system.view(input),
      optimize_view: () => optimize.view(),
      optimize_state: () => optimize.state(),
      optimize_apply: (input) => optimize.apply(input),
      optimize_undo: (input) => optimize.undo(input),
      disk_view: () => disk.view(),
      disk_refresh: async () => ({ started: disk.refresh() }),
      disk_clean: async ({ ids, scannedAt }) => {
        try {
          await disk.view();
          disk.clean(ids, scannedAt);
        } catch (cause) {
          throw new experimental_PluginRpcRefusal({ code: "invalid", message: cause instanceof Error ? cause.message : String(cause) });
        }
        return { started: true };
      },
    });

    // A thread that settled while the plugin was not loaded sent no event.
    for (const [name, report] of Object.entries({ standup, secondReport })) {
      void report.reconcile().catch((error: unknown) => bb.log.warn(`${name} reconcile failed: ${String(error)}`));
    }
  };
}

export default createPlugin(runGh);
