// Start Presets backend: presets, provider usage, chats' git facts and shelved projects.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { chatGitSchema, createChatGit } from "./chat-git";
import { configSchema, DEFAULT_CONFIG, type Config } from "./config";
import { DOCK_LABELS } from "./dock";
import { modeSchema } from "./notify";
import { createNotify } from "./notify-server";
import { hasQuestions } from "./questions";
import { READY } from "./ready-channel";
import { arrangeSections, SHELF } from "./shelf-order";
import { lifecyclesSchema, THREADS, threadsGroupSchema, type ThreadsGroupState } from "./threads-group";
import { tagTitle, taskTicket } from "./ticket-title";
import {
  fromReading,
  GET_METHOD,
  grokSpend,
  LIST_METHOD,
  listedSchema,
  pickResource,
  readingSchema,
  usageSchema,
  type Spend,
  type Usage,
} from "./usage";

const run = promisify(execFile);
/** bb's provider id for Grok Build, whose pay-as-you-go spend bb's usage leaves out. */
const GROK = "acp-grok";
/** Under the rows' minute poll, so each poll after the first starts a new read in the background. */
const SPEND_FRESH_MS = 50_000;
/** A failed `grok` keeps the last spend on screen this long, then shows none. */
const SPEND_KEEP_MS = 10 * 60_000;
/** How long the rows wait for a first spend read before going without it. */
const SPEND_WAIT_MS = 150;

const PERSONAL = "personal";
/** Where bb keeps threads without a project. */
const PERSONAL_ID = "proj_personal";

const listPreferencesSchema = z.object({
  sectionOrder: z.array(z.string()),
  hiddenGroups: z.array(z.string()),
  collapsedSections: z.array(z.string()),
  showEmptyProjects: z.boolean(),
  threadLifecycles: lifecyclesSchema,
});
type ListPreferences = z.infer<typeof listPreferencesSchema>;

const startSchema = z.object({
  projectId: z.string(),
  personal: z.boolean(),
  command: z.string(),
  providerId: z.string(),
  model: z.string(),
  permissionMode: z.enum(["accept-edits", "auto", "full"]),
});
export type Start = z.infer<typeof startSchema>;

const overviewSchema = z.object({
  groups: z.array(
    z.object({ name: z.string(), presets: z.array(z.object({ label: z.string(), start: startSchema })) }),
  ),
  problems: z.array(z.string()),
});
export type Overview = z.infer<typeof overviewSchema>;

export const rpcContract = defineRpcContract({
  overview: { input: z.null(), output: overviewSchema },
  usage: { input: z.object({ providerId: z.string().min(1) }), output: usageSchema },
  chatGit: { input: z.object({ threadIds: z.array(z.string().min(1)).max(200), early: z.boolean().optional() }), output: z.record(z.string(), chatGitSchema) },
  asking: { input: z.object({ threadIds: z.array(z.string().min(1)).max(200) }), output: z.array(z.string()) },
  shelf: { input: z.null(), output: z.array(z.string()) },
  setShelved: { input: z.object({ projectId: z.string().min(1), shelved: z.boolean() }), output: z.array(z.string()) },
  arrangeShelf: { input: z.object({ projectIds: z.array(z.string().min(1)).max(500) }), output: z.null() },
  threadsGroup: { input: z.null(), output: threadsGroupSchema },
  foldThreads: { input: z.object({ folded: z.boolean() }), output: z.null() },
  setLifecycles: { input: z.object({ lifecycles: lifecyclesSchema }), output: z.null() },
  ready: { input: z.null(), output: z.array(z.string()) },
  setReady: { input: z.object({ threadIds: z.array(z.string().min(1)).min(1).max(200), ready: z.boolean() }), output: z.array(z.string()) },
  notifyMode: { input: z.null(), output: modeSchema },
  setNotifyMode: { input: z.object({ mode: modeSchema }), output: modeSchema },
});

function expandHome(path: string): string {
  return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
}

function parseConfig(text: string): Config {
  return configSchema.parse(JSON.parse(text));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function message(error: unknown): string {
  if (error instanceof z.ZodError)
    return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
  return error instanceof Error ? error.message : String(error);
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    config: {
      type: "string",
      label: "Пресеты (JSON)",
      description: "Кнопки на экране нового чата и папки фабрик. Формат описан в README плагина.",
      experimental_multiline: true,
      default: JSON.stringify(DEFAULT_CONFIG, null, 2),
    },
    ticketPrefixes: {
      type: "string",
      label: "Префиксы тикетов",
      description: "Через запятую, например TASK, OPS. Название чата про тикет начинается с [TASK-101]. Пусто: выключено.",
      default: "",
    },
    dockBadge: {
      type: "select",
      label: "Число на значке в Dock",
      description: "Какие чаты считает красный кружок на значке bb. Только в приложении bb на компьютере, не в браузере.",
      options: Object.keys(DOCK_LABELS),
      experimental_optionLabels: DOCK_LABELS,
      default: "all",
    },
  });

  async function overview(): Promise<Overview> {
    const problems: string[] = [];
    let config: Config;
    try {
      config = parseConfig((await settings.get()).config);
    } catch (error) {
      problems.push(`Ошибка в настройке пресетов: ${message(error)}`);
      config = configSchema.parse(DEFAULT_CONFIG);
    }

    const projects = await bb.sdk.projects.list({ includePersonal: true });
    const resolve = (project: string) => {
      const path = expandHome(project);
      const found = projects.find((candidate) =>
        project === PERSONAL
          ? candidate.id === PERSONAL_ID
          : candidate.sources.some((source) => source.path === path),
      );
      if (found === undefined) problems.push(`Нет проекта bb для ${project}`);
      return found;
    };
    const start = (
      projectId: string,
      project: string,
      preset: { command: string; model?: string; permissionMode?: Start["permissionMode"] },
    ): Start => ({
      projectId,
      personal: project === PERSONAL,
      command: preset.command,
      providerId: config.providerId,
      model: preset.model ?? config.model,
      permissionMode: preset.permissionMode ?? config.permissionMode,
    });

    const groups: Overview["groups"] = [];
    for (const group of config.groups) {
      const project = resolve(group.project);
      if (project === undefined) continue;
      groups.push({
        name: group.project === PERSONAL ? "Без проекта" : project.name,
        presets: group.presets.map((preset) => ({
          label: preset.label,
          start: start(project.id, group.project, preset),
        })),
      });
    }

    return { groups, problems: [...new Set(problems)] };
  }

  /** The provider's limits from the usage source bb's footer card reads too; null when no source lists it. */
  async function sourceUsage(providerId: string): Promise<Usage | null> {
    const { primaryHostId } = await bb.sdk.system.config();
    const sources = await bb.sdk.plugins.experimental_discoverRpc({ method: LIST_METHOD });
    const listed = await Promise.all(
      sources.map(({ pluginId }) =>
        bb.sdk.plugins
          .callRpc({ pluginId, method: LIST_METHOD, input: {}, outputSchema: listedSchema, signal: AbortSignal.timeout(10_000) })
          .then(
            ({ resources }) => resources.map((resource) => ({ ...resource, pluginId })),
            // One source failing does not hide the others.
            (error) => (bb.log.warn(`usage sources of ${pluginId}: ${message(error)}`), []),
          ),
      ),
    );
    const resource = pickResource(listed.flat(), providerId, primaryHostId);
    if (resource === null) return null;
    const reading = await bb.sdk.plugins.callRpc({
      pluginId: resource.pluginId,
      method: GET_METHOD,
      input: { resourceId: resource.id, refresh: false },
      outputSchema: readingSchema,
      signal: AbortSignal.timeout(45_000),
    });
    return fromReading(reading);
  }

  async function builtInUsage(providerId: string): Promise<Usage> {
    const found = (await bb.sdk.system.usageLimits({ providerId }))[providerId];
    if (found === undefined) return { status: "unsupported", windows: [] };
    return usageSchema.parse({ status: found.status, windows: found.status === "ok" ? found.windows : [] });
  }

  let spend: { value: Spend | null; at: number; okAt: number } | null = null;
  let spendRead: Promise<Spend | null> | null = null;
  function readSpend(): Promise<Spend | null> {
    const env = { ...process.env, PATH: [process.env.PATH, join(homedir(), ".grok", "bin")].filter(Boolean).join(delimiter) };
    spendRead ??= run("grok", ["usage", "--json"], { env, timeout: 20_000 })
      .then(
        ({ stdout }) => {
          const value = grokSpend(parseJson(stdout));
          spend = { value, at: Date.now(), okAt: Date.now() };
          return value;
        },
        (error) => {
          bb.log.warn(`grok usage: ${message(error)}`);
          const kept = spend !== null && Date.now() - spend.okAt < SPEND_KEEP_MS ? spend : null;
          spend = { value: kept?.value ?? null, at: Date.now(), okAt: kept?.okAt ?? 0 };
          return spend.value;
        },
      )
      .finally(() => {
        spendRead = null;
      });
    return spendRead;
  }
  /** The last known spend at once, read again in the background; a first read gets a moment, then the rows go without it. */
  async function grokSpendNow(): Promise<{ value: Spend | null; pending: boolean }> {
    if (spend !== null) {
      if (Date.now() - spend.at >= SPEND_FRESH_MS) void readSpend();
      return { value: spend.value, pending: false };
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), SPEND_WAIT_MS)));
    const first = await Promise.race([readSpend(), late]);
    clearTimeout(timer);
    return first === "late" ? { value: null, pending: true } : { value: first, pending: false };
  }

  async function usage(providerId: string): Promise<Usage> {
    const [found, spent] = await Promise.all([
      // A failing source leaves the provider to bb's built-in reading.
      sourceUsage(providerId).catch((error) => (bb.log.warn(`usage of ${providerId}: ${message(error)}`), null)),
      providerId === GROK ? grokSpendNow() : Promise.resolve(null),
    ]);
    const limits = found ?? (await builtInUsage(providerId));
    if (limits.status !== "ok" || spent === null) return limits;
    return { ...limits, spend: spent.value, ...(spent.pending ? { spendPending: true } : {}) };
  }


  const chatGit = createChatGit(bb, async () => {
    const config = parseConfig((await settings.get()).config);
    return config.factories.map((factory) => join(expandHome(factory.root), factory.runsFolder, "runs"));
  });

  /** The threads among these whose last reply holds a form. */
  async function asking(threadIds: string[]): Promise<string[]> {
    const found: string[] = [];
    const queue = [...threadIds];
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        try {
          if (hasQuestions((await bb.sdk.threads.output({ threadId: id })).output ?? "")) found.push(id);
        } catch (error) {
          bb.log.warn(`Last reply of ${id}: ${message(error)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    return found;
  }

  const shelf = async () => (await bb.storage.kv.get<string[]>(SHELF)) ?? [];

  // One write at a time: two quick drags must not overwrite each other.
  let writing: Promise<unknown> = Promise.resolve();
  const setShelved = (projectId: string, shelved: boolean) => {
    const next = writing.then(async () => {
      const rest = (await shelf()).filter((id) => id !== projectId);
      const ids = shelved ? [...rest, projectId] : rest;
      await bb.storage.kv.set(SHELF, ids);
      bb.realtime.publish(SHELF, ids);
      return ids;
    });
    writing = next.catch(() => undefined);
    return next;
  };

  // The user's "ready to push" marks: set and cleared by hand only, so they live in the database, which outlasts kv.
  const db = bb.storage.database();
  bb.storage.migrate(db, ["CREATE TABLE ready_threads (thread_id TEXT PRIMARY KEY, marked_at INTEGER NOT NULL) WITHOUT ROWID"]);
  const ready = () => (db.prepare("SELECT thread_id AS id FROM ready_threads ORDER BY marked_at, thread_id").all() as { id: string }[]).map(({ id }) => id);
  const setReady = (threadIds: string[], on: boolean) => {
    const write = on
      ? db.prepare("INSERT OR IGNORE INTO ready_threads (thread_id, marked_at) VALUES (?, ?)")
      : db.prepare("DELETE FROM ready_threads WHERE thread_id = ?");
    db.transaction(() => threadIds.forEach((id) => (on ? write.run(id, Date.now()) : write.run(id))))();
    const ids = ready();
    bb.realtime.publish(READY, ids);
    return ids;
  };

  // The sidebar's order, filter, hidden and folded groups are the thread list's own preferences.
  async function readList(): Promise<ListPreferences> {
    const { preferences } = await bb.sdk.plugins.callRpc({
      pluginId: "thread-list",
      method: "listPreferences",
      input: null,
      outputSchema: z.object({ preferences: listPreferencesSchema }),
    });
    return preferences;
  }
  async function writeList(key: keyof ListPreferences, value: string[]): Promise<null> {
    await bb.sdk.plugins.callRpc({
      pluginId: "thread-list",
      method: "setPreference",
      input: { key, value },
      outputSchema: z.unknown(),
    });
    return null;
  }

  async function arrangeShelf(projectIds: string[]): Promise<null> {
    const { sectionOrder } = await readList();
    return writeList("sectionOrder", arrangeSections(sectionOrder, projectIds, new Set(await shelf())));
  }

  async function threadsGroup(): Promise<ThreadsGroupState> {
    const list = await readList();
    return {
      shown: list.showEmptyProjects && !list.hiddenGroups.includes(THREADS),
      folded: list.collapsedSections.includes(THREADS),
      lifecycles: list.threadLifecycles,
      sectionOrder: list.sectionOrder,
    };
  }

  async function foldThreads(folded: boolean): Promise<null> {
    const rest = (await readList()).collapsedSections.filter((key) => key !== THREADS);
    return writeList("collapsedSections", folded ? [...rest, THREADS] : rest);
  }

  /** Titles this plugin wrote: when the user takes the tag off one, it stays off. */
  const tagged = new Map<string, string>();

  async function tagThread(threadId: string): Promise<void> {
    const { ticketPrefixes } = await settings.get();
    if (ticketPrefixes.trim() === "") return;
    const { title } = await bb.sdk.threads.get({ threadId });
    if (!title || tagged.get(threadId)?.replace(/^\[[^\]]+\]\s*/, "") === title) return;
    const [first] = await bb.sdk.threads.events.list({ threadId, types: ["client/turn/requested"], order: "asc", limit: "1" });
    const input = first?.type === "client/turn/requested" ? first.data.input : [];
    const task = input.flatMap((part) => (part.type === "text" && part.visibility !== "agent-only" ? [part.text] : [])).join("\n");
    const next = tagTitle(title, taskTicket(task, ticketPrefixes), ticketPrefixes);
    if (next === title) return;
    tagged.set(threadId, next);
    await bb.sdk.threads.update({ threadId, title: next });
  }

  bb.onDispose(
    bb.sdk.subscribe({
      event: "thread:changed",
      callback: ({ id, changes }) => {
        try {
          if (id !== undefined && changes.includes("thread-deleted") && ready().includes(id)) setReady([id], false);
        } catch (error) {
          bb.log.warn(`Ready mark of ${id}: ${message(error)}`);
        }
        if (id === undefined || !(changes.includes("title-changed") || changes.includes("thread-created"))) return;
        tagThread(id).catch((error) => bb.log.warn(`Ticket tag of ${id}: ${message(error)}`));
      },
    }),
  );

  const notify = createNotify(bb);

  bb.rpc.register(rpcContract, {
    overview,
    usage: ({ providerId }) => usage(providerId),
    chatGit: ({ threadIds, early }) => chatGit(threadIds, early),
    asking: ({ threadIds }) => asking(threadIds),
    shelf,
    setShelved: ({ projectId, shelved }) => setShelved(projectId, shelved),
    arrangeShelf: ({ projectIds }) => arrangeShelf(projectIds),
    threadsGroup,
    foldThreads: ({ folded }) => foldThreads(folded),
    setLifecycles: ({ lifecycles }) => writeList("threadLifecycles", lifecycles),
    ready,
    setReady: ({ threadIds, ready: on }) => setReady(threadIds, on),
    notifyMode: notify.mode,
    setNotifyMode: ({ mode }) => notify.setMode(mode),
  });
}
