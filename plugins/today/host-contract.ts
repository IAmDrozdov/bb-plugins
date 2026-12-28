// The calls the server makes to this plugin's host entry: session logs, the «Диск» scan and cleanup, and process samples.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { actionSchema, cleanResultSchema, layoutSchema, scanSchema } from "./disk-model";
import { hourSchema, limitReadingSchema, providerSchema } from "./usage-parse";
import { sampleSchema } from "./system-model";

/** A folder typed in a setting: absolute or from `~/`, without `.` or `..` parts. */
export const folderSchema = z.string().regex(/^~?(\/(?!\.{0,2}(\/|$))[^/\0\n]+){1,40}$/);

const logFile = z.object({
  path: z.string(),
  provider: providerSchema,
  /** The session the file's tokens count toward; a Claude subagent file counts toward its parent. */
  sessionId: z.string(),
  size: z.number(),
  mtimeMs: z.number(),
});
export type LogFile = z.infer<typeof logFile>;

export const hostContract = defineRpcContract({
  usage_files: {
    input: z
      .object({
        since: z.number(),
        /** The second Claude Code account's config folder, listed from its own time. */
        second: z.object({ dir: folderSchema, since: z.number() }).strict().nullable(),
      })
      .strict(),
    output: z.object({ files: z.array(logFile) }),
    experimental_retryable: true,
  },
  usage_read: {
    input: z
      .object({
        files: z
          .array(
            z
              .object({
                path: z.string(),
                provider: providerSchema,
                sessionId: z.string(),
                offset: z.number().int().min(0),
                carry: z.string(),
              })
              .strict(),
          )
          .max(200),
        /** The second account's config folder; its logs are readable only while it is given. */
        second: folderSchema.nullable(),
      })
      .strict(),
    output: z.object({
      files: z.array(
        z.object({
          path: z.string(),
          /** The file was shorter than the offset and was read again from the start. */
          reset: z.boolean(),
          offset: z.number(),
          size: z.number(),
          mtimeMs: z.number(),
          carry: z.string(),
          hours: z.array(hourSchema),
          limit: limitReadingSchema.nullable(),
          aiTitle: z.string().nullable(),
          customTitle: z.string().nullable(),
        }),
      ),
      /** Files that could not be read; the server leaves their rows as they were. */
      failed: z.array(z.object({ path: z.string(), error: z.string() })),
    }),
  },
  usage_names: {
    input: z.object({}).strict(),
    output: z.object({
      /** Claude Code desktop sessions: the CLI session, the app's own id and its title. */
      claude: z.array(z.object({ sessionId: z.string(), appSessionId: z.string(), title: z.string() })),
      /** Codex threads by id, with their names. */
      codex: z.array(z.object({ sessionId: z.string(), title: z.string() })),
    }),
    experimental_retryable: true,
  },
  disk_scan: {
    input: z.object({ roots: z.array(z.string().min(1).max(4096)).max(20), inUse: z.array(z.string()), layout: layoutSchema }).strict(),
    output: scanSchema,
  },
  disk_clean: {
    input: z
      .object({
        roots: z.array(z.string().min(1).max(4096)).max(20),
        inUse: z.array(z.string()),
        layout: layoutSchema,
        items: z
          .array(
            z
              .object({ id: z.string(), title: z.string(), bytes: z.number(), fingerprint: z.string(), group: z.enum(["safe", "ask"]), action: actionSchema })
              .strict(),
          )
          .max(500),
      })
      .strict(),
    output: z.object({ results: z.array(cleanResultSchema) }),
  },
  disk_archive: {
    /** `second`: the second Claude Code account's config folder, whose transcripts are archived too. */
    input: layoutSchema.pick({ archive: true }).extend({ second: folderSchema.nullable() }).strict(),
    output: z.object({ copied: z.number(), updated: z.number(), versions: z.number(), failed: z.array(z.string()) }),
  },
  /** One sample of the processes and memory; `footprint` also reads what each process takes, a costlier call, `gpu` who uses the GPU. */
  system_sample: {
    input: z.object({ footprint: z.boolean(), gpu: z.boolean() }).strict(),
    output: sampleSchema,
  },
});
