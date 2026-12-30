// Types and schemas shared by the server, the host entry and the app.
import { z } from "zod";

export type TaskKind = "command" | "agent";

// Scripts (`local_script`) run inside the provider with no output file; bb's own card shows them.
const COMMAND_TYPES = new Set(["local_bash"]);
const AGENT_TYPES = new Set(["local_agent", "local_subagent"]);

/** The row kind for a provider task type; null for kinds this plugin does not show (workflows, scripts). */
export function kindOf(taskType: string): TaskKind | null {
  if (COMMAND_TYPES.has(taskType)) return "command";
  if (AGENT_TYPES.has(taskType)) return "agent";
  return null;
}

export const threadIdSchema = z.string().trim().min(1).max(160);
export const itemIdSchema = z.string().min(1).max(200);
export const familyIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const sessionIdSchema = z.string().regex(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);

export const taskKindSchema = z.enum(["command", "agent"]);
export const taskStateSchema = z.enum(["running", "completed", "failed", "stopped", "unknown"]);
export type TaskState = z.infer<typeof taskStateSchema>;

export const runningTaskSchema = z.object({
  itemId: z.string(),
  kind: taskKindSchema,
  description: z.string(),
  startedAt: z.number().nullable(),
  stoppable: z.boolean(),
});
export type RunningTask = z.infer<typeof runningTaskSchema>;

export const stepSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({ kind: z.literal("tool"), id: z.string(), tool: z.string(), text: z.string() }),
  z.object({ kind: z.literal("result"), id: z.string(), error: z.boolean() }),
  z.object({ kind: z.literal("report"), text: z.string() }),
]);
export type Step = z.infer<typeof stepSchema>;

export const commandChunkSchema = z.object({
  found: z.boolean(),
  text: z.string(),
  cursor: z.number().int().min(0),
  /** The text replaces what the client holds instead of following it. */
  reset: z.boolean(),
  /** Bytes left out before `text`: the start of a long file, or output that came faster than one read. */
  skippedBytes: z.number().int().min(0),
});
export type CommandChunk = z.infer<typeof commandChunkSchema>;

export const agentCursorSchema = z.object({
  offset: z.number().int().min(0),
  /** The read stopped inside a line too long to keep; the next read drops the rest of it. */
  skipPartial: z.boolean(),
});
export type AgentCursor = z.infer<typeof agentCursorSchema>;

export const agentChunkSchema = z.object({
  found: z.boolean(),
  prompt: z.string().nullable(),
  steps: z.array(stepSchema),
  cursor: agentCursorSchema,
  reset: z.boolean(),
  skippedBytes: z.number().int().min(0),
});
export type AgentChunk = z.infer<typeof agentChunkSchema>;

export const outputCursorSchema = z.union([
  z.object({ kind: z.literal("command"), offset: z.number().int().min(0) }),
  z.object({ kind: z.literal("agent"), cursor: agentCursorSchema }),
]);
export type OutputCursor = z.infer<typeof outputCursorSchema>;

export const taskDetailSchema = z.object({
  itemId: z.string(),
  kind: taskKindSchema,
  description: z.string(),
  /** The full command line, for a command. */
  command: z.string().nullable(),
  /** The agent's kind as bb labels it, such as "reviewer agent". */
  agentLabel: z.string().nullable(),
  startedAt: z.number().nullable(),
  endedAt: z.number().nullable(),
  state: taskStateSchema,
  exitCode: z.number().int().nullable(),
  summary: z.string().nullable(),
  error: z.string().nullable(),
  stoppable: z.boolean(),
  usage: z.object({ totalTokens: z.number(), toolUses: z.number(), durationMs: z.number() }).nullable(),
});
export type TaskDetail = z.infer<typeof taskDetailSchema>;

/** One file a command names, or code written inside the command itself (`inline`). */
export const flowFileSchema = z.object({
  id: z.number().int().min(0),
  label: z.string(),
  /** Absolute, or under `$HOME` / `$TMPDIR` of the thread's machine; null when only the run knows it. */
  path: z.string().nullable(),
  /** The command surely uses it as a file. Others are shown only if such a file exists. */
  sure: z.boolean(),
  inline: z.object({ text: z.string(), language: z.string() }).nullable(),
});
export type FlowFile = z.infer<typeof flowFileSchema>;

export const flowStepSchema = z.object({
  /** Where the step stands in the command's text. */
  start: z.number().int(),
  end: z.number().int(),
  kind: z.enum(["run", "loop", "branch"]),
  joiner: z.enum(["then", "and", "or"]),
  background: z.boolean(),
  /** `:` without a text empties the file it is redirected to. */
  stages: z.array(z.object({ program: z.string(), text: z.string() })),
  /** Files it runs, reads and writes, by id. */
  scripts: z.array(z.number().int()),
  reads: z.array(z.number().int()),
  writes: z.array(z.object({ file: z.number().int(), append: z.boolean(), stream: z.enum(["out", "err", "both"]) })),
  /** What of its output reaches the task's own output: everything it prints, its errors only, or nothing. */
  terminal: z.enum(["out", "err"]).nullable(),
});
export type FlowStep = z.infer<typeof flowStepSchema>;

export const flowSchema = z.object({
  command: z.string(),
  /** False when the command could not be taken apart and is shown as one step. */
  parsed: z.boolean(),
  steps: z.array(flowStepSchema),
  files: z.array(flowFileSchema),
});
export type Flow = z.infer<typeof flowSchema>;

/** What the machine says about one of a command's files. `hidden` is a secret: it exists, its text is never read. */
export const fileFactSchema = z.object({
  status: z.enum(["text", "binary", "hidden", "missing", "other"]),
  path: z.string().nullable(),
  /** The path with the home folder as `~`. */
  shown: z.string(),
  size: z.number().int().min(0),
  modifiedAt: z.number().int().nullable(),
  /** Time since the last write, by the machine's own clock. */
  ageMs: z.number().int().min(0).nullable(),
});
export type FileFact = z.infer<typeof fileFactSchema>;

/** A text the client shows: the growing end of an output, or a source file from its start. */
export const fileWantSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("tail"), file: z.number().int().min(0), cursor: z.number().int().min(0).nullable() }),
  z.object({ mode: z.literal("whole"), file: z.number().int().min(0), version: z.string().max(80).nullable() }),
]);
export type FileWant = z.infer<typeof fileWantSchema>;
export const MAX_WANTS = 3;

export const fileTextSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("tail"), file: z.number().int(), chunk: commandChunkSchema }),
  z.object({ mode: z.literal("whole"), file: z.number().int(), version: z.string(), text: z.string(), truncated: z.boolean() }),
]);
export type FileText = z.infer<typeof fileTextSchema>;

export const flowStateSchema = z.object({
  /** By file id; null for code written inside the command. */
  facts: z.array(fileFactSchema.nullable()),
  texts: z.array(fileTextSchema),
});
export type FlowState = z.infer<typeof flowStateSchema>;

export const viewSchema = z.object({
  task: taskDetailSchema.nullable(),
  output: z.union([
    z.object({ kind: z.literal("command"), chunk: commandChunkSchema }),
    z.object({ kind: z.literal("agent"), chunk: agentChunkSchema }),
  ]).nullable(),
  /** Why the output could not be read this time; the task itself may still be fine. */
  outputError: z.string().nullable(),
  /** A command's files; null when there are none to look at, or they could not be. */
  files: flowStateSchema.nullable(),
  /** Which reading of the command `files` goes by; another key than the client's means its flow is out of date. */
  flowKey: z.string().nullable(),
});
export type View = z.infer<typeof viewSchema>;
