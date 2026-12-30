// What the card reads and asks for.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { gameSchema, jobRefSchema, jobSchema, threadIdSchema } from "./host-contract";

export const CHANGED = "changed";

const rowJobSchema = jobSchema.omit({ threadId: true, kind: true, pids: true }).extend({ app: z.boolean(), busy: z.boolean() });

const threadRowSchema = z.object({
  id: threadIdSchema,
  title: z.string(),
  depth: z.number(),
  /** `background`: its turn is over, its commands or processes are not. */
  state: z.enum(["running", "background", "waiting", "paused", "resuming"]),
  /** When the turn or the pause began, or when it asked. */
  since: z.number().nullable(),
  cpu: z.number(),
  jobs: z.array(rowJobSchema),
  /** Why the last attempt to send it on failed. */
  error: z.string().nullable(),
});

export const overviewSchema = z.object({
  /** False where processes cannot be told apart by thread: only threads are listed then. */
  processes: z.boolean(),
  cores: z.number(),
  /** Percent of one core over everything the threads run. */
  cpu: z.number(),
  /** Threads that wait for the user, the latest question first. `stoppable`: its turn or its background work is not over, so a pause has something to stop. */
  waiting: z.array(threadRowSchema.extend({ stoppable: z.boolean() })),
  /** Threads that work or are on pause, children under their parents. */
  threads: z.array(threadRowSchema),
  /** Processes of threads that do nothing, below the busy mark. */
  idle: z.array(z.object({ id: threadIdSchema, title: z.string(), job: rowJobSchema })),
  /** Automations that are on, the nearest first. */
  schedules: z.array(z.object({ id: z.string(), projectId: z.string(), name: z.string(), nextRunAt: z.number().nullable() })),
  /** Automations turned off by a pause. `missed`: its only time has passed. */
  pausedSchedules: z.array(z.object({ id: z.string(), projectId: z.string(), name: z.string(), runAt: z.number().nullable(), missed: z.boolean(), error: z.string().nullable() })),
  /** Why the automations could not be read this time. */
  schedulesProblem: z.string().nullable(),
  /** When everything was paused; null when only single threads are. */
  quietSince: z.number().nullable(),
  /** Why the processes could not be read this time. */
  problem: z.string().nullable(),
});
export type Overview = z.infer<typeof overviewSchema>;

/** `soft`: goes on, but slower and out of the way; for bb's own window, without moving pictures. */
export const modeSchema = z.enum(["keep", "soft", "stop"]);
export type Mode = z.infer<typeof modeSchema>;
const kindSchema = z.enum(["window", "thread", "stand", "app"]);

export const reliefItemSchema = z.object({
  id: z.string(),
  kind: kindSchema,
  title: z.string(),
  depth: z.number(),
  /** A thread that works, or whose processes do. A stand: its thread waits and will go on with it. */
  working: z.boolean(),
  /** Containers that stop together with it. */
  stands: z.array(z.object({ name: z.string(), containers: z.number() })),
  /** The thread a stand without a working one belongs to. */
  owner: z.string().nullable(),
  can: z.array(modeSchema),
  /** What each of the two ready choices does with it. */
  presets: z.object({ work: modeSchema, game: modeSchema }),
  pids: z.array(z.number()),
  /** Of its containers, which no process of this machine stands for: percent of one core, and bytes. */
  cpu: z.number(),
  mem: z.number(),
});
export type ReliefItem = z.infer<typeof reliefItemSchema>;

export const reliefRowSchema = z.object({ id: z.string(), kind: kindSchema, mode: modeSchema, title: z.string(), at: z.number(), error: z.string().nullable(), /** A stopped thread whose messages wait. A finished one is only unloaded: the next message wakes it. */ held: z.boolean() });
/** A row with what its thread runs now: slowed work does not count as work of the fast cores. */
const reliefRowNowSchema = reliefRowSchema.extend({ pids: z.array(z.number()) });
export type ReliefRow = z.infer<typeof reliefRowSchema>;
/** Numbers of the machine at the moment the mode went on; the caller measures them. */
export const beforeSchema = z.object({ cpu: z.number(), mem: z.number(), gpu: z.number().nullable() }).strict();
const reliefOnSchema = z.object({ since: z.number(), game: z.string().nullable(), before: beforeSchema.nullable(), rows: z.array(reliefRowNowSchema) });

/** `working`: as the user saw the thread. `byHand`: not from a preset, so an app's choice is remembered. */
const choiceSchema = z.object({ id: z.string().min(1).max(300), mode: modeSchema, working: z.boolean().optional(), byHand: z.boolean().optional() }).strict();

export const reliefSchema = z.object({
  /** False where processes cannot be told apart by thread. */
  supported: z.boolean(),
  game: gameSchema.nullable(),
  on: reliefOnSchema.nullable(),
  /** What the running step does now. */
  busy: z.enum(["apply", "undo"]).nullable(),
  /** What the last step could not do. */
  problems: z.array(z.string()),
  items: z.array(reliefItemSchema),
});
export type Relief = z.infer<typeof reliefSchema>;

export const rpcContract = defineRpcContract({
  /** What the sidebar shows at work, which cannot be found from here without a process on this machine, and what it shows
      waiting for the user. */
  overview: { input: z.object({ working: z.array(threadIdSchema).max(500), waiting: z.array(threadIdSchema).max(500) }).strict(), output: overviewSchema },
  /** Which of these ended their last reply with a form. */
  asking: { input: z.object({ threadIds: z.array(threadIdSchema).max(200) }).strict(), output: z.array(threadIdSchema) },
  /** Cheap: whether anything is on pause, and whether bb's window keeps still. */
  state: { input: z.null(), output: z.object({ on: z.boolean(), still: z.boolean() }) },
  /** Single threads stop and wait; `everything` also ends the processes that keep the CPU busy. */
  pause: {
    input: z.object({ threadIds: z.array(threadIdSchema).max(500), scheduleIds: z.array(z.string().max(100)).max(500), everything: z.boolean() }).strict(),
    output: z.object({ paused: z.number(), failed: z.array(z.string()) }),
  },
  resume: { input: z.object({ threadIds: z.array(threadIdSchema).max(500).nullable() }).strict(), output: z.object({ resuming: z.number() }) },
  schedule: { input: z.object({ id: z.string().max(100), action: z.enum(["resume", "run", "forget"]) }).strict(), output: z.null() },
  endProcess: { input: jobRefSchema, output: z.object({ ended: z.boolean() }) },
  /** The game mode: what can be let go, and what has been. The dashboard plugin calls these. */
  relief: { input: z.null(), output: reliefSchema },
  /** Cheap: which game runs and since when the mode is on. */
  relief_state: {
    input: z.null(),
    output: z.object({ game: gameSchema.pick({ key: true, name: true }).nullable(), on: reliefOnSchema.pick({ since: true, game: true }).extend({ changes: z.number() }).nullable(), busy: z.boolean() }),
  },
  /** Starts the work and answers at once: `relief` tells how it goes. */
  relief_apply: {
    input: z.object({ choices: z.array(choiceSchema).min(1).max(1_000), before: beforeSchema.nullable() }).strict(),
    output: z.object({ started: z.boolean() }),
  },
  /** Brings back the given ones, or everything. */
  relief_undo: { input: z.object({ ids: z.array(z.string().max(300)).max(1_000).nullable() }).strict(), output: z.object({ started: z.boolean() }) },
});
