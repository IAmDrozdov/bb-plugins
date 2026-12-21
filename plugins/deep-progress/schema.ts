import { z } from "zod";

const step = z.object({
  text: z.string(),
  status: z.enum(["pending", "active", "completed", "failed"]),
});
const estimate = z.object({ at: z.number(), samples: z.number(), shortest: z.number(), longest: z.number() });
const entry = z.object({
  id: z.string(),
  parent: z.string().nullable(),
  title: z.string(),
  archived: z.boolean(),
  hidden: z.boolean(),
  state: z.enum(["working", "waiting", "failed", "stopped", "finished", "idle", "queued", "unknown"]),
  reason: z.string(),
  start: z.number().nullable(),
  end: z.number().nullable(),
  /** Who asked for the latest turn: the user or the parent (`task`), or a notice such as a child's report. */
  turnBy: z.enum(["task", "notice"]).nullable(),
  /** Start of the latest turn the user or the parent asked for. */
  workStart: z.number().nullable(),
  last: z.number(),
  message: z.string(),
  messageAt: z.number().nullable(),
  messageSeq: z.number().nullable(),
  action: z.string(),
  actionAt: z.number().nullable(),
  plan: z.array(step),
  planAt: z.number().nullable(),
  /** The plan was made before the latest turn. */
  planOld: z.boolean(),
  questions: z.array(z.string()),
  questionsSeq: z.number().nullable(),
  estimate: estimate.nullable(),
  background: z.array(z.string()),
  waitingFor: z.array(z.string()),
  stale: z.boolean(),
  /** A secondary read failed or a window was cut: the row may miss facts. */
  partial: z.boolean(),
  /** An archived quiet thread whose events wait until the history is opened. */
  deferred: z.boolean(),
});
export const report = z.object({
  at: z.number(),
  rows: z.array(entry),
  missing: z.number(),
  pending: z.number(),
});

export type Entry = z.infer<typeof entry>;
export type Report = z.infer<typeof report>;
export type Step = z.infer<typeof step>;

const request = z.object({
  text: z.string(),
  seq: z.number(),
  at: z.number(),
  by: z.enum(["user", "parent"]),
  /** Only the start of a long request was read. */
  cut: z.boolean(),
  queued: z.boolean(),
});
const source = z.object({ seq: z.number(), at: z.number(), anchor: z.number().nullable(), nested: z.boolean() });
const check = source.extend({
  name: z.string(),
  result: z.enum(["ok", "failed", "unknown"]),
  /** What the result rests on: the exit status, a test summary in the output, or nothing reliable. */
  basis: z.enum(["exit", "output", "none"]),
  code: z.number().nullable(),
  passed: z.number().nullable(),
  failed: z.number().nullable(),
  /** A filter or file list ran only part of the tests. */
  part: z.boolean(),
  /** The exit status belongs to another part of a pipeline or list. */
  piped: z.boolean(),
  afterEdit: z.boolean(),
  afterCommand: z.boolean(),
});
const edit = source.extend({
  file: z.string(),
  kind: z.enum(["add", "update", "delete"]),
  failed: z.boolean(),
});
export const evidence = z.object({
  id: z.string(),
  at: z.number(),
  initial: request.nullable(),
  /** Later requests from the user or the parent, newest first. */
  requests: z.array(request),
  /** Requests read while looking for them, and whether the search reached the thread's start. */
  scanned: z.object({ count: z.number(), complete: z.boolean() }),
  reply: z
    .object({
      text: z.string(),
      seq: z.number(),
      at: z.number(),
      /** What started the turn of this reply: a task, or a notice such as a child's report. */
      after: z.enum(["task", "notice"]).nullable(),
      notice: z.string(),
    })
    .nullable(),
  questions: z.object({ seq: z.number(), at: z.number(), titles: z.array(z.string()) }).nullable(),
  edits: z.array(edit),
  checks: z.array(check),
  /** The oldest event read, when the read did not reach the initial request. */
  from: z.object({ seq: z.number(), at: z.number() }).nullable(),
  limited: z.boolean(),
  incomplete: z.boolean(),
});
export type Evidence = z.infer<typeof evidence>;
export type Check = z.infer<typeof check>;
export type Request = z.infer<typeof request>;
