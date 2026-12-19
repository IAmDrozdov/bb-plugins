// Shape and defaults of the one user setting; see README.md.
import { z } from "zod";

const permissionMode = z.enum(["accept-edits", "auto", "full"]);

const presetSchema = z
  .object({
    label: z.string().trim().min(1),
    command: z.string().trim().default(""),
    model: z.string().min(1).optional(),
    permissionMode: permissionMode.optional(),
  })
  .strict();

export const configSchema = z
  .object({
    providerId: z.string().min(1).default("claude-code"),
    model: z.string().min(1).default("claude-opus-5-5"),
    permissionMode: permissionMode.default("auto"),
    /** Project folder, or "personal" for chats without a project. */
    groups: z.array(z.object({ project: z.string().min(1), presets: z.array(presetSchema) }).strict()),
    /** Agent harnesses whose run records link a chat to its worktree and pull requests: `<root>/<runsFolder>/runs/<KEY>/record.json`. */
    factories: z
      .array(z.object({ root: z.string().min(1), runsFolder: z.string().regex(/^(?!\.{1,2}$)[A-Za-z0-9._-]+$/).default("agent_runs") }).strict())
      .default([]),
  })
  .strict();
export type Config = z.infer<typeof configSchema>;

export const DEFAULT_CONFIG: z.input<typeof configSchema> = {
  providerId: "claude-code",
  model: "claude-opus-5-5",
  permissionMode: "auto",
  groups: [],
  factories: [],
};
