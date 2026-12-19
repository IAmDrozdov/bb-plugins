// The calls the frontend makes to the plugin's server, and the tags that refresh its reads.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { checkIdSchema, fixDetailSchema, fixModeSchema, fixSummarySchema, idSchema, runDetailSchema, runSummarySchema } from "./model";

/** How many runs one read may ask for: as many as the plugin looks at. */
export const MAX_RUNS = 400;

const path = z.string().min(1).max(4096);
/** An opened record: there, gone, or a file that is not readable. */
const opened = <T extends z.ZodType>(value: T) =>
  z.discriminatedUnion("status", [
    z.object({ status: z.literal("ok"), value }),
    z.object({ status: z.literal("missing") }),
    z.object({ status: z.literal("damaged"), message: z.string() }),
  ]);

const fixes = z.array(fixSummarySchema);

const targetSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  checks: z.array(checkIdSchema),
  enabled: z.boolean(),
  /** The folder is still there. */
  exists: z.boolean(),
  /** May have the `server` check. */
  serverCapable: z.boolean(),
  /** The engine can fix it, not only report. */
  fixable: z.boolean(),
});
export type Target = z.infer<typeof targetSchema>;

const settingsViewSchema = z.object({
  /** False until the settings name the engine's repository and the folder of records; nothing else is known then. */
  ready: z.boolean(),
  /** Why `config.json` cannot be read; the list is empty then. */
  error: z.string().nullable(),
  /** False until `config.json` exists: the list shows what the engine starts with. */
  stored: z.boolean(),
  /** Null for a mode this plugin does not know. */
  fixMode: fixModeSchema.nullable(),
  targets: z.array(targetSchema),
  /** Why the engine could not say what it can check and fix, such as a script that is not there. */
  engineError: z.string().nullable(),
});
export type SettingsView = z.infer<typeof settingsViewSchema>;

export const rpcContract = defineRpcContract({
  /** The named runs that have a readable record, the run that goes now, and the fixes in work that none of them found. */
  runs: {
    input: z.object({ ids: z.array(idSchema).max(MAX_RUNS) }).strict(),
    output: z.object({
      runs: z.array(z.object({ run: runSummarySchema, fixes })),
      running: runSummarySchema.nullable(),
      /** An audit can start outside bb's list, but its fix still needs a place there. */
      elsewhere: fixes,
    }),
    tags: () => ["runs"],
  },
  run_get: {
    input: z.object({ id: idSchema }).strict(),
    output: z.object({ run: opened(runDetailSchema), fixes }),
    tags: ({ id }) => [`run:${id}`],
  },
  fix_get: {
    input: z.object({ id: idSchema }).strict(),
    output: opened(fixDetailSchema),
    tags: ({ id }) => [`fix:${id}`],
  },
  fix_diff: {
    input: z.object({ id: idSchema }).strict(),
    output: z.object({ files: z.array(z.object({ path: z.string(), patch: z.string() })), truncated: z.boolean() }),
    tags: ({ id }) => [`fix:${id}`],
  },
  /** The log is named by its step: the browser never sends a file name. */
  log_get: {
    input: z.object({ fixId: idSchema, stepId: z.string().min(1).max(40) }).strict(),
    output: z.object({ found: z.boolean(), text: z.string(), skippedBytes: z.number() }),
    tags: ({ fixId }) => [`fix:${fixId}`, `log:${fixId}`],
  },
  /** `updatedAt` names the version of the fix that was on the screen. */
  fix_approve: { input: z.object({ id: idSchema, updatedAt: z.number() }).strict(), output: z.object({ ok: z.literal(true) }) },
  fix_reject: { input: z.object({ id: idSchema }).strict(), output: z.object({ ok: z.literal(true) }) },
  settings_get: { input: z.null(), output: settingsViewSchema, tags: () => ["config"] },
  /** Folders of bb's projects that are not on the list yet. */
  suggestions: {
    input: z.null(),
    output: z.object({ folders: z.array(z.object({ name: z.string(), path: z.string() })) }),
    tags: () => ["config"],
  },
  fix_mode_set: { input: z.object({ mode: fixModeSchema }).strict(), output: settingsViewSchema },
  target_add: { input: z.object({ path }).strict(), output: settingsViewSchema },
  target_update: {
    input: z.object({ id: z.string().min(1).max(128), enabled: z.boolean().optional(), checks: z.array(checkIdSchema).max(4).optional() }).strict(),
    output: settingsViewSchema,
  },
  target_remove: { input: z.object({ id: z.string().min(1).max(128) }).strict(), output: settingsViewSchema },
});
