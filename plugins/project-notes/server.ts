// Project Notes backend: one note per bb project.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { NOTE_MAX_LENGTH, NOTES_CHANGED } from "./shared";
import { createNotes } from "./notes";
import { LANGUAGES } from "./strings";

export const rpcContract = defineRpcContract({
  list: { input: z.null(), output: z.record(z.string(), z.string()) },
  save: {
    input: z.object({ projectId: z.string().min(1).max(200), body: z.string().max(NOTE_MAX_LENGTH) }),
    output: z.null(),
  },
});

/** Local day as YYYY-MM-DD. */
function localDay(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export default async function plugin(bb: BbPluginApi) {
  bb.settings.define({
    language: { type: "select", label: "Language", options: [...LANGUAGES], experimental_optionLabels: { en: "English", ru: "Русский" }, default: "en" },
  });
  const notes = await createNotes(bb.storage, {
    today: () => localDay(new Date()),
    warn: (message) => bb.log.warn(message),
  });

  bb.rpc.register(rpcContract, {
    list: async () => notes.all(),
    save: async ({ projectId, body }) => {
      await notes.save(projectId, body);
      bb.realtime.publish(NOTES_CHANGED, null);
      return null;
    },
  });
}
