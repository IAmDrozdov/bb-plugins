// Start Presets backend: presets, provider usage, chats' git facts and shelved projects.
import { homedir } from "node:os";
import { join } from "node:path";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { chatGitSchema, createChatGit } from "./chat-git";
import { configSchema, DEFAULT_CONFIG, type Config } from "./config";
import { hasQuestions } from "./questions";
import { arrangeSections, SHELF } from "./shelf-order";
import { lifecyclesSchema, THREADS, threadsGroupSchema, type ThreadsGroupState } from "./threads-group";
import { tagTitle, taskTicket } from "./ticket-title";
import { usageSchema, type Usage } from "./usage";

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
});

function expandHome(path: string): string {
  return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
}

function parseConfig(text: string): Config {
  return configSchema.parse(JSON.parse(text));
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

  async function usage(providerId: string): Promise<Usage> {
    const found = (await bb.sdk.system.usageLimits({ providerId }))[providerId];
    if (found === undefined) return { status: "unsupported", windows: [] };
    return usageSchema.parse({ status: found.status, windows: found.status === "ok" ? found.windows : [] });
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
        if (id === undefined || !(changes.includes("title-changed") || changes.includes("thread-created"))) return;
        tagThread(id).catch((error) => bb.log.warn(`Ticket tag of ${id}: ${message(error)}`));
      },
    }),
  );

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
  });
}
