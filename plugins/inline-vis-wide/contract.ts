import { z } from "zod";

export const REPORT_LIMIT = 48_000;
export const SCRIPT_LIMIT = 12_000;
export const NARRATION_FILE = "report-narration.m4a";
export const threadIdSchema = z.string().regex(/^thr_[a-z0-9]+$/);

export const startInput = z.object({
  threadId: threadIdSchema,
  title: z.string().trim().min(1).max(160),
  report: z.string().trim().min(1).max(REPORT_LIMIT),
}).strict();

export type StartNarrationInput = z.infer<typeof startInput>;

export const startOutput = z.object({
  threadId: threadIdSchema,
  projectId: z.string().min(1),
});
