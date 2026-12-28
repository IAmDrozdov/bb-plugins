// What the server asks of the machine: which processes belong to threads, to end or slow some of them, and the other
// levers of the game mode: containers, apps and which game runs.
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
  /** Every process of the job: whoever measures memory and the GPU adds them up. */
  pids: z.array(z.number().int().positive()),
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

/** A container as `docker ps` names it, with what `docker stats` last said about it. */
export const containerSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{12,64}$/),
  name: z.string().max(200),
  project: z.string().max(200).nullable(),
  folder: z.string().max(4096).nullable(),
  /** Percent of one core. */
  cpu: z.number().min(0),
  /** Bytes. */
  mem: z.number().min(0),
});
export type Container = z.infer<typeof containerSchema>;
export const bundleIdSchema = z.string().regex(/^[\w.-]{1,155}$/);
export const appSchema = z.object({ id: bundleIdSchema, name: z.string().max(200), pids: z.array(z.number().int().positive()) });
export type App = z.infer<typeof appSchema>;
/** Parts of a path that tell a game. */
export const foldersSchema = z.array(z.string().min(3).max(300)).max(20);
/** `key` is one launch of the game. */
export const gameSchema = z.object({ key: z.string().max(80), name: z.string().max(100), pids: z.array(z.number().int().positive()) });
export type Game = z.infer<typeof gameSchema>;

export const hostContract = defineRpcContract({
  scan: { input: z.object({}).strict(), output: scanSchema, experimental_retryable: true },
  end: {
    input: z.object({ jobs: z.array(jobRefSchema).max(500) }).strict(),
    /** The jobs that were still there and are ended now. */
    output: z.object({ ended: z.array(jobSchema.pick({ threadId: true, name: true })) }),
  },
  /** The game that runs now. */
  game: { input: z.object({ folders: foldersSchema }).strict(), output: z.object({ game: gameSchema.nullable() }), experimental_retryable: true },
  /** What else can be let go. Containers are null while Docker does not answer. */
  surroundings: {
    input: z.object({ folders: foldersSchema }).strict(),
    output: z.object({ apps: z.array(appSchema), containers: z.array(containerSchema).nullable(), window: z.array(z.number().int().positive()) }),
    experimental_retryable: true,
  },
  /** Moves everything a thread runs to the background priority of macOS, or back. */
  slow: { input: z.object({ threadIds: z.array(threadIdSchema).max(500), on: z.boolean() }).strict(), output: z.object({ changed: z.number() }) },
  /** `missing`: containers that are not there any more. */
  containers: {
    input: z.object({ ids: z.array(containerSchema.shape.id).max(200), action: z.enum(["stop", "start"]) }).strict(),
    output: z.object({ failed: z.array(z.string()), missing: z.array(z.string()) }),
  },
  /** `left`: apps that still run after a request to quit. */
  apps: { input: z.object({ ids: z.array(bundleIdSchema).max(100), action: z.enum(["quit", "open"]), folders: foldersSchema }).strict(), output: z.object({ left: z.array(z.string()) }) },
});
