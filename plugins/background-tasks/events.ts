// Reads a background task's facts out of bb's thread events; pure, so the server can page and cache around it.
import { z } from "zod";
import { kindOf, type TaskKind, type TaskState } from "./shared";
export { firstLine } from "./text";

const usageSchema = z.object({ totalTokens: z.number(), toolUses: z.number(), durationMs: z.number() });

const backgroundItemSchema = z.object({
  type: z.literal("backgroundTask"),
  id: z.string(),
  familyId: z.string().optional(),
  taskType: z.string(),
  description: z.string(),
  taskStatus: z.string(),
  summary: z.string().optional(),
  error: z.string().optional(),
  outputFile: z.string().optional(),
  parentToolCallId: z.string().optional(),
  usage: usageSchema.optional(),
});
type BackgroundItem = z.infer<typeof backgroundItemSchema>;

const parentItemSchema = z.object({
  type: z.string(),
  id: z.string(),
  command: z.string().optional(),
  aggregatedOutput: z.string().optional(),
  label: z.string().optional(),
  presentation: z.object({ detail: z.string().optional() }).optional(),
});

/** The parts of a bb thread event this plugin reads. */
export interface RawEvent {
  seq: number | string;
  type: string;
  createdAt: number | string;
  data?: unknown;
}

const eventDataSchema = z.object({ providerThreadId: z.string().optional(), item: z.unknown().optional() });

export interface TaskStart {
  itemId: string;
  seq: number;
  startedAt: number;
  kind: TaskKind;
  taskType: string;
  description: string;
  familyId: string | null;
  sessionId: string | null;
  parentToolCallId: string | null;
}

export interface TaskParent {
  command: string | null;
  outputPath: string | null;
  /** The folder the command started in, when bb's text names it. */
  cwd: string | null;
  agentLabel: string | null;
}

export interface TaskEnd {
  state: TaskState;
  endedAt: number;
  exitCode: number | null;
  summary: string | null;
  error: string | null;
  outputFile: string | null;
  usage: z.infer<typeof usageSchema> | null;
}

const toNumber = (value: number | string): number => (typeof value === "number" ? value : Number(value));

function itemOf(event: RawEvent): { item: unknown; sessionId: string | null } | null {
  const data = eventDataSchema.safeParse(event.data);
  if (!data.success) return null;
  return { item: data.data.item, sessionId: data.data.providerThreadId ?? null };
}

function backgroundItem(event: RawEvent, itemId: string): BackgroundItem | null {
  const found = itemOf(event);
  if (found === null) return null;
  const item = backgroundItemSchema.safeParse(found.item);
  return item.success && item.data.id === itemId ? item.data : null;
}

/** The `item/started` event that opened the task, if this is it. */
export function readStart(event: RawEvent, itemId: string): TaskStart | null {
  if (event.type !== "item/started") return null;
  const item = backgroundItem(event, itemId);
  const kind = item === null ? null : kindOf(item.taskType);
  if (item === null || kind === null) return null;
  return {
    itemId,
    seq: toNumber(event.seq),
    startedAt: toNumber(event.createdAt),
    kind,
    taskType: item.taskType,
    description: item.description,
    familyId: item.familyId ?? null,
    sessionId: itemOf(event)?.sessionId ?? null,
    parentToolCallId: item.parentToolCallId ?? null,
  };
}

const OUTPUT_PATH = /Output is being written to: (\/[^\n]*?\.output)(?=[.,;\s]|$)/;

const SESSION_CWD = /Session cwd remains (\/.*?); directory changes/;

/** What the tool call that started the task says: the full command, and where its output goes. */
export function readParent(event: RawEvent, parentToolCallId: string): TaskParent | null {
  const found = itemOf(event);
  const item = parentItemSchema.safeParse(found?.item);
  if (!item.success || item.data.id !== parentToolCallId) return null;
  const { command, aggregatedOutput, label, presentation } = item.data;
  return {
    command: command ?? null,
    outputPath: aggregatedOutput?.match(OUTPUT_PATH)?.[1] ?? null,
    cwd: aggregatedOutput?.match(SESSION_CWD)?.[1] ?? null,
    agentLabel: item.data.type === "delegation" ? (presentation?.detail ?? label ?? null) : null,
  };
}

const EXIT_CODE = /exit code (-?\d+)/i;

export function stateOf(taskStatus: string): TaskState {
  switch (taskStatus) {
    case "running":
    case "pending":
    case "paused":
      return "running";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "killed":
    case "stopped":
      return "stopped";
    default:
      return "unknown";
  }
}

/** The task's end, from `item/backgroundTask/completed`. */
export function readEnd(event: RawEvent, itemId: string): TaskEnd | null {
  if (event.type !== "item/backgroundTask/completed") return null;
  const item = backgroundItem(event, itemId);
  if (item === null) return null;
  const exit = item.summary?.match(EXIT_CODE)?.[1];
  const state = stateOf(item.taskStatus);
  return {
    state: state === "running" ? "unknown" : state,
    endedAt: toNumber(event.createdAt),
    exitCode: exit === undefined ? null : Number(exit),
    summary: item.summary ?? null,
    error: item.error ?? null,
    outputFile: item.outputFile ?? null,
    usage: item.usage ?? null,
  };
}

/** An output file a running task's progress event names. */
export function readProgressOutput(event: RawEvent, itemId: string): string | null {
  if (event.type !== "item/backgroundTask/progress") return null;
  return backgroundItem(event, itemId)?.outputFile ?? null;
}
