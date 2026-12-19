// Calls the server makes to this plugin's host entry, on the thread's machine.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { agentChunkSchema, agentCursorSchema, commandChunkSchema, familyIdSchema, fileWantSchema, flowStateSchema, MAX_WANTS, sessionIdSchema } from "./shared";

const pathSchema = z.string().min(1).max(4096);

export const hostContract = defineRpcContract({
  readCommandOutput: {
    input: z.object({ path: pathSchema, familyId: familyIdSchema, cursor: z.number().int().min(0).nullable() }).strict(),
    output: commandChunkSchema,
    experimental_retryable: true,
  },
  readAgentTranscript: {
    input: z
      .object({ path: pathSchema.nullable(), sessionId: sessionIdSchema, familyId: familyIdSchema, cursor: agentCursorSchema.nullable() })
      .strict(),
    output: agentChunkSchema,
    experimental_retryable: true,
  },
  readFlowFiles: {
    input: z.object({ paths: z.array(pathSchema.nullable()).max(64), wants: z.array(fileWantSchema).max(MAX_WANTS) }).strict(),
    output: flowStateSchema,
    experimental_retryable: true,
  },
});
