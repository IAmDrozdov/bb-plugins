import { z } from "zod";

// Input includes cache reads and writes. Reasoning is a subset of output.
export const tokens = z.object({
  input: z.number(),
  read: z.number(),
  write: z.number(),
  output: z.number(),
  reasoning: z.number(),
  total: z.number(),
});
export type Tokens = z.infer<typeof tokens>;
const span = z.object({ start: z.number(), end: z.number() });
export type Span = z.infer<typeof span>;
export const call = span.extend({
  model: z.string(),
  action: z.string(),
  tokens,
  agent: z.string().optional(),
  source: z.enum(["codex", "claude-code", "bb", "aggregate"]),
});
export type Call = z.infer<typeof call>;

const turn = span.extend({ model: z.string(), state: z.string() });
const tool = span.extend({ name: z.string(), state: z.string() });
export type Turn = z.infer<typeof turn>;
export type Tool = z.infer<typeof tool>;

const thread = z.object({
  id: z.string(),
  parent: z.string().nullable(),
  title: z.string(),
  provider: z.string(),
  status: z.string(),
  hidden: z.boolean(),
  archived: z.boolean(),
  turns: z.array(turn),
  tools: z.array(tool),
  calls: z.array(call),
  notes: z.array(z.string()),
});
export type Thread = z.infer<typeof thread>;

export const step = z.object({
  index: z.number(),
  label: z.string(),
  phase: z.string().nullable(),
  model: z.string(),
  status: z.string(),
  cached: z.boolean(),
  childThreadId: z.string().nullable(),
  providerRetryAttempts: z.number(),
  reportedTokens: z.number().optional(),
  createdAt: z.number(),
  startedAt: z.number().nullable(),
  finishedAt: z.number().nullable(),
});
export const runView = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  createdAt: z.number(),
  startedAt: z.number().nullable(),
  finishedAt: z.number().nullable(),
  phases: z.array(z.object({ title: z.string(), calls: z.array(step) })),
  unphasedCalls: z.array(step),
});
export const workflow = span.extend({
  snapshotSeq: z.number().optional(),
  id: z.string(),
  name: z.string(),
  owner: z.string(),
  status: z.string(),
  steps: z.array(step),
  workers: z.array(z.string()),
  phases: z.array(z.string()),
});
export type Workflow = z.infer<typeof workflow>;

export const report = z.object({
  threads: z.array(thread),
  workflows: z.array(workflow),
  notes: z.array(z.string()),
  at: z.number(),
});
export type Report = z.infer<typeof report>;

// A live card only exposes the names of the workflow, phase and agent.
// A report links directly to the snapshot it displayed.
export const agentRequest = z
  .object({
    threadId: z.string().min(1).max(160),
    label: z.string().max(4096),
    target: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("snapshot"),
        seq: z.number().int().positive(),
        itemId: z.string(),
        index: z.number().int().positive(),
      }),
      z.object({
        kind: z.literal("card"),
        name: z.string(),
        phase: z.string().nullable(),
        occurrence: z.number().int().nonnegative(),
      }),
    ]),
  })
  .strict();
export type AgentRequest = z.infer<typeof agentRequest>;

export const agentDetails = z.object({
  input: z.string().optional(),
  output: z.string().optional(),
  inputPreview: z.boolean().optional(),
  outputPreview: z.boolean().optional(),
  status: z.string(),
  error: z.string().optional(),
  tokens: tokens.optional(),
  reported: z.number().optional(),
  cached: z.boolean(),
});
export type AgentDetails = z.infer<typeof agentDetails>;
