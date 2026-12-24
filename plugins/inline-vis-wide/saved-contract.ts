import { z } from "zod";
import { threadIdSchema } from "./contract.js";

export const SAVED_REPORT_CHANGE = "bb-saved-report-change";
export const SAVED_REPORT_LIMIT = 20 * 1024 * 1024;

export const savedId = z.number().int().positive();
export const savedThread = z.object({ threadId: threadIdSchema });
export const savedVersion = z.object({
  id: savedId,
  sourceKey: z.string(),
  title: z.string(),
  messageSeq: z.number().int().nonnegative().nullable(),
  version: savedId,
  savedAt: z.number().int().nonnegative(),
});
export const saveReportInput = savedThread.extend({
  sourceKey: z.string().min(1).max(8192),
  title: z.string().trim().min(1).max(240),
  messageSeq: savedVersion.shape.messageSeq,
  html: z.string().min(1).max(SAVED_REPORT_LIMIT),
});
export type SaveReportInput = z.infer<typeof saveReportInput>;
export type SavedVersion = z.infer<typeof savedVersion>;

export const findSavedInput = saveReportInput.pick({ threadId: true, sourceKey: true, html: true });
/** `version`: the saved copy of exactly this page. `older`: other versions of the same source are saved. */
export const findSavedOutput = z.object({ version: savedVersion.nullable(), older: z.boolean() });

export const saveReportOutput = z.object({ version: savedVersion, created: z.boolean() });
