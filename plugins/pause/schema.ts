// What the card reads and asks for.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { jobRefSchema, jobSchema, threadIdSchema } from "./host-contract";

export const CHANGED = "changed";

const rowJobSchema = jobSchema.omit({ threadId: true, kind: true }).extend({ app: z.boolean(), busy: z.boolean() });

export const overviewSchema = z.object({
  /** False where processes cannot be told apart by thread: only threads are listed then. */
  processes: z.boolean(),
  cores: z.number(),
  /** Percent of one core over everything the threads run. */
  cpu: z.number(),
  /** Threads that work or keep the CPU busy, children under their parents. */
  threads: z.array(
    z.object({ id: threadIdSchema, title: z.string(), depth: z.number(), running: z.boolean(), cpu: z.number(), jobs: z.array(rowJobSchema) }),
  ),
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
  paused: z.array(
    z.object({ id: threadIdSchema, title: z.string(), pausedAt: z.number(), wasRunning: z.boolean(), ended: z.array(z.string()), resuming: z.boolean(), error: z.string().nullable() }),
  ),
  /** Why the processes could not be read this time. */
  problem: z.string().nullable(),
});
export type Overview = z.infer<typeof overviewSchema>;

export const rpcContract = defineRpcContract({
  overview: { input: z.null(), output: overviewSchema },
  /** Cheap: only whether anything is on pause. */
  state: { input: z.null(), output: z.object({ on: z.boolean() }) },
  pause: {
    input: z.object({ threadIds: z.array(threadIdSchema).max(500), scheduleIds: z.array(z.string().max(100)).max(500), everything: z.boolean() }).strict(),
    output: z.object({ paused: z.number(), failed: z.array(z.string()) }),
  },
  resume: { input: z.object({ threadIds: z.array(threadIdSchema).max(500).nullable() }).strict(), output: z.object({ resuming: z.number() }) },
  schedule: { input: z.object({ id: z.string().max(100), action: z.enum(["resume", "run", "forget"]) }).strict(), output: z.null() },
  endProcess: { input: jobRefSchema, output: z.object({ ended: z.boolean() }) },
});
