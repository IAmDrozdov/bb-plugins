// Background Tasks server: lists a thread's running commands and agents, reads their output through the host entry, stops them.
import { createHash } from "node:crypto";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { firstLine, stateOf } from "./events";
import { readFlow } from "./flow";
import { hostContract } from "./host-contract";
import { TaskIndex, type Entry } from "./task-index";
import {
  fileWantSchema,
  flowSchema,
  itemIdSchema,
  kindOf,
  MAX_WANTS,
  outputCursorSchema,
  runningTaskSchema,
  threadIdSchema,
  viewSchema,
  type FileWant,
  type Flow,
  type FlowState,
  type OutputCursor,
  type RunningTask,
  type TaskDetail,
  type View,
} from "./shared";

export const MAX_THREADS_PER_CALL = 40;

export const rpcContract = defineRpcContract({
  tasks: {
    input: z.object({ threadIds: z.array(threadIdSchema).min(1).max(MAX_THREADS_PER_CALL) }).strict(),
    output: z.object({ threads: z.record(z.string(), z.array(runningTaskSchema)) }),
  },
  view: {
    input: z
      .object({
        threadId: threadIdSchema,
        itemId: itemIdSchema,
        cursor: outputCursorSchema.nullable(),
        /** The command's files to read, by their id in its flow; null leaves the files alone. */
        wants: z.array(fileWantSchema).max(MAX_WANTS).nullable().default(null),
        /** The key of the flow those ids are from. */
        flowKey: z.string().max(80).nullable().default(null),
      })
      .strict(),
    output: viewSchema,
  },
  /** A command taken apart. `key` changes if its folder or variables become known later. */
  flow: {
    input: z.object({ threadId: threadIdSchema, itemId: itemIdSchema }).strict(),
    output: z.object({ flow: flowSchema.nullable(), key: z.string().nullable(), hostId: z.string().nullable() }),
  },
  stop: {
    input: z.object({ threadId: threadIdSchema, itemId: itemIdSchema }).strict(),
    output: z.object({ stopped: z.boolean(), message: z.string().nullable() }),
  },
});

type Sdk = BbPluginApi["sdk"];
type Listed = Awaited<ReturnType<Sdk["threads"]["experimental_backgroundTasks"]["list"]>>["backgroundTasks"][number];

async function eachLimited<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await run(items[next++]!);
    }),
  );
}

/** The machine a thread runs on and its working folder there. */
interface Place {
  hostId: string | null;
  cwd: string | null;
  at: number;
}

/** A command's flow and the key that names this reading of it. */
interface Reading {
  flow: Flow;
  key: string;
}

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function detailOf(entry: Entry | null, running: Listed | undefined): TaskDetail | null {
  const kind = entry?.start.kind ?? (running ? kindOf(running.taskType) : null);
  if (kind === null || (entry === null && running === undefined)) return null;
  const end = running ? null : (entry?.end ?? null);
  return {
    itemId: entry?.start.itemId ?? running!.itemId,
    kind,
    description: running?.description ?? entry!.start.description,
    command: entry?.parent?.command ?? null,
    agentLabel: entry?.parent?.agentLabel ?? null,
    startedAt: entry?.start.startedAt ?? null,
    endedAt: end?.endedAt ?? null,
    // Gone from bb's running list but no end event yet: bb is still settling it.
    state: running ? stateOf(running.taskStatus) : (end?.state ?? "unknown"),
    exitCode: end?.exitCode ?? null,
    summary: end?.summary ?? null,
    error: end?.error ?? null,
    stoppable: running?.stoppable ?? false,
    usage: end?.usage ?? null,
  };
}

export default function plugin(bb: BbPluginApi) {
  // Read by the frontend only.
  bb.settings.define({
    hideCard: {
      type: "boolean",
      label: "Прятать карточку над полем ввода",
      description: "Карточка bb «Running background command/agent» повторяет строки задач в сайдбаре. Там же, во вкладке задачи, есть её вывод и «Остановить».",
      default: false,
    },
  });
  const index = new TaskIndex(() => bb.sdk);
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const places = new Map<string, Place>();
  const flows = new WeakMap<Entry, Reading>();

  async function placeOf(threadId: string, signal: AbortSignal): Promise<Place> {
    const cached = places.get(threadId);
    // A thread whose machine is not attached yet is asked again soon.
    if (cached && Date.now() - cached.at < (cached.hostId === null ? 10_000 : 300_000)) return cached;
    // The list row carries the machine; an archived thread can still have a task settling.
    let place: Place = { hostId: null, cwd: null, at: Date.now() };
    for (const archived of [false, true]) {
      const [thread] = await bb.sdk.threads.list({ threadIds: [threadId], archived, includeHidden: true, limit: 1, signal });
      if (thread !== undefined) {
        place = { hostId: thread.environmentHostId, cwd: thread.environmentPath ?? null, at: Date.now() };
        break;
      }
    }
    if (places.size > 500) places.clear();
    places.set(threadId, place);
    return place;
  }

  async function flowOf(entry: Entry, signal: AbortSignal): Promise<Reading | null> {
    const command = entry.parent?.command ?? null;
    if (entry.start.kind !== "command" || command === null) return null;
    const known = flows.get(entry);
    if (known !== undefined) return known;
    const [{ cwd }, storage] = await Promise.all([
      placeOf(entry.threadId, signal),
      bb.sdk.threads.storageLocation({ threadId: entry.threadId, signal }).catch(() => null),
    ]);
    const env: Record<string, string> = storage === null ? {} : { BB_THREAD_STORAGE: storage.storageRootPath };
    const from = entry.parent?.cwd ?? cwd;
    const flow = readFlow(command, { cwd: from, env });
    const reading = { flow, key: createHash("sha1").update(JSON.stringify([command, flow.files.map((file) => file.path)])).digest("hex") };
    // Read again next time while something it depends on is unknown.
    if (storage !== null && from !== null) flows.set(entry, reading);
    return reading;
  }

  /** The state of a command's files. The paths come from the command bb recorded, never from the client. */
  async function readFiles(entry: Entry, flowKey: string | null, wants: FileWant[], signal: AbortSignal): Promise<Pick<View, "files" | "flowKey">> {
    const reading = await flowOf(entry, signal);
    if (reading === null) return { files: null, flowKey: null };
    const { flow, key } = reading;
    const { hostId } = await placeOf(entry.threadId, signal);
    if (key !== flowKey || hostId === null || !flow.files.some((file) => file.path !== null)) return { files: null, flowKey: key };
    const files: FlowState = await host.call("readFlowFiles", { paths: flow.files.map((file) => file.path), wants: wants.filter((want) => want.file < flow.files.length) }, { hostId, signal });
    return { files, flowKey: key };
  }

  async function readOutput(entry: Entry, cursor: OutputCursor | null, signal: AbortSignal): Promise<Pick<View, "output" | "outputError">> {
    const { start } = entry;
    if (start.familyId === null) return { output: null, outputError: "bb не сообщил идентификатор задачи." };
    const { hostId } = await placeOf(entry.threadId, signal);
    if (hostId === null) return { output: null, outputError: "У треда нет машины, вывод читать негде." };
    if (start.kind === "command") {
      const path = entry.end?.outputFile ?? entry.parent?.outputPath ?? null;
      if (path === null) return { output: null, outputError: entry.parentTries < 5 ? null : "bb не назвал файл с выводом этой команды." };
      const chunk = await host.call(
        "readCommandOutput",
        { path, familyId: start.familyId, cursor: cursor?.kind === "command" ? cursor.offset : null },
        { hostId, signal },
      );
      return { output: { kind: "command", chunk }, outputError: null };
    }
    if (start.sessionId === null) return { output: null, outputError: "bb не сообщил сессию агента." };
    const chunk = await host.call(
      "readAgentTranscript",
      {
        path: entry.end?.outputFile ?? entry.progressOutput,
        sessionId: start.sessionId,
        familyId: start.familyId,
        cursor: cursor?.kind === "agent" ? cursor.cursor : null,
      },
      { hostId, signal },
    );
    return { output: { kind: "agent", chunk }, outputError: null };
  }

  bb.rpc.register(rpcContract, {
    async tasks({ threadIds }, { experimental_signal: signal }) {
      const threads: Record<string, RunningTask[]> = {};
      await eachLimited([...new Set(threadIds)], 4, async (threadId) => {
        try {
          const { backgroundTasks } = await bb.sdk.threads.experimental_backgroundTasks.list({ threadId, signal });
          const shown = backgroundTasks.filter((task) => kindOf(task.taskType) !== null && stateOf(task.taskStatus) === "running");
          const entries = await index.starts(threadId, shown.map((task) => task.itemId), signal).catch(() => new Map<string, Entry>());
          threads[threadId] = shown.map((task) => ({
            itemId: task.itemId,
            kind: kindOf(task.taskType)!,
            description: firstLine(task.description) || "Без описания",
            startedAt: entries.get(task.itemId)?.start.startedAt ?? null,
            stoppable: task.stoppable,
          }));
        } catch (cause) {
          // Left out: the client keeps what it last showed for this thread.
          if (!signal.aborted) bb.log.debug(`tasks of ${threadId}: ${errorText(cause)}`);
        }
      });
      return { threads };
    },

    async flow({ threadId, itemId }, { experimental_signal: signal }) {
      const entry = await index.start(threadId, itemId, signal);
      if (entry === null) return { flow: null, key: null, hostId: null };
      await index.parent(entry, signal);
      const reading = await flowOf(entry, signal);
      return { flow: reading?.flow ?? null, key: reading?.key ?? null, hostId: (await placeOf(threadId, signal)).hostId };
    },

    async view({ threadId, itemId, cursor, wants, flowKey }, { experimental_signal: signal }) {
      const [{ backgroundTasks }, entry] = await Promise.all([
        bb.sdk.threads.experimental_backgroundTasks.list({ threadId, signal }),
        index.start(threadId, itemId, signal),
      ]);
      const running = backgroundTasks.find((task) => task.itemId === itemId);
      if (entry !== null) {
        await index.parent(entry, signal);
        await index.refresh(entry, signal);
      }
      const task = detailOf(entry, running);
      if (task === null) return { task: null, output: null, outputError: null, files: null, flowKey: null };
      if (entry === null) return { task, output: null, files: null, flowKey: null, outputError: "Начало задачи не найдено в событиях треда, вывод недоступен." };
      const unread = { files: null, flowKey: null };
      const [output, files] = await Promise.all([
        readOutput(entry, cursor, signal).catch((cause: unknown) => {
          if (signal.aborted) throw cause;
          return { output: null, outputError: errorText(cause) };
        }),
        wants === null
          ? unread
          : readFiles(entry, flowKey, wants, signal).catch((cause: unknown) => {
              if (signal.aborted) throw cause;
              bb.log.debug(`files of ${threadId}/${itemId}: ${errorText(cause)}`);
              return unread;
            }),
      ]);
      return { task, ...output, ...files };
    },

    async stop({ threadId, itemId }, { experimental_signal: signal }) {
      const { backgroundTasks } = await bb.sdk.threads.experimental_backgroundTasks.list({ threadId, signal });
      const task = backgroundTasks.find((each) => each.itemId === itemId);
      if (task === undefined) return { stopped: false, message: "Задача уже завершилась." };
      if (!task.stoppable) return { stopped: false, message: "Эту задачу bb остановить не может." };
      const { progress } = await bb.sdk.threads.experimental_backgroundTasks.stop({ threadId, itemId });
      return { stopped: true, message: progress === "in-progress" ? "Остановка отправлена, задача завершается." : null };
    },
  });
}
