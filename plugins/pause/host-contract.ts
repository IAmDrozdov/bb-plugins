// What the server asks of the machine: which processes belong to threads, and to end some of them.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const threadIdSchema = z.string().regex(/^thr_[a-z0-9]{4,40}$/);

export const jobSchema = z.object({
  threadId: threadIdSchema,
  /** The process everything else in the job descends from. */
  pid: z.number().int().positive(),
  /** Together with the pid it names one process for good: pids come back. */
  startedAt: z.string().max(40),
  /** The busiest program of the job, a base name without arguments. */
  name: z.string().max(64),
  /** Processes in the job. */
  count: z.number().int().positive(),
  /** Percent of one core. */
  cpu: z.number().min(0),
  kind: z.enum([
    /** What the agent started or left behind: a pause ends it when it is busy. */
    "job",
    /** An app opened on the desktop: the user may be in it, so only a click ends it. */
    "app",
    /** The agent with its own helpers: bb stops it, it is never ended from here. */
    "agent",
    /** A bb terminal with all that runs in it: the user's, never ended from here. */
    "terminal",
  ]),
});
export type Job = z.infer<typeof jobSchema>;

export const jobRefSchema = jobSchema.pick({ threadId: true, pid: true, startedAt: true }).strict();
export type JobRef = z.infer<typeof jobRefSchema>;

export const scanSchema = z.object({
  /** False where a process does not tell which thread started it. */
  supported: z.boolean(),
  cores: z.number().int().min(1),
  jobs: z.array(jobSchema),
});
export type Scan = z.infer<typeof scanSchema>;

export const hostContract = defineRpcContract({
  scan: { input: z.object({}).strict(), output: scanSchema, experimental_retryable: true },
  end: {
    input: z.object({ jobs: z.array(jobRefSchema).max(500) }).strict(),
    /** The jobs that were still there and are ended now. */
    output: z.object({ ended: z.array(jobSchema.pick({ threadId: true, name: true })) }),
  },
});
