import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { call } from "./schema";

export const sessionId = z.string().regex(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
export const hostContract = defineRpcContract({
  session: {
    input: z
      .object({ provider: z.enum(["codex", "claude-code"]), id: sessionId, since: z.number(), completed: z.boolean().optional() })
      .strict(),
    output: z.object({ calls: z.array(call), partial: z.boolean() }),
  },
});
