import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { call, tokens } from "./schema";

export const sessionId = z.string().regex(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
export const hostContract = defineRpcContract({
  workflowAgent: {
    input: z
      .object({
        id: sessionId,
        taskId: z.string().regex(/^[\w-]{1,120}$/),
        index: z.number().int().positive(),
        label: z.string(),
        phase: z.string().nullable(),
        startedAt: z.number().optional(),
      })
      .strict(),
    output: z.object({
      input: z.string().optional(),
      output: z.string().optional(),
      tokens: tokens.optional(),
    }),
  },
  session: {
    input: z
      .object({
        provider: z.enum(["codex", "claude-code"]),
        id: sessionId,
        since: z.number(),
        completed: z.boolean().optional(),
      })
      .strict(),
    output: z.object({ calls: z.array(call), partial: z.boolean() }),
  },
});
