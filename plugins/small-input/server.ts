// Small Input: the settings the frontend reads, and the reviews its panel starts.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { parseReviewers } from "./reviewers";
import { reviews } from "./reviews";
import { LANGUAGES, stringsFor } from "./strings";

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    language: { type: "select", label: "Language", options: [...LANGUAGES], experimental_optionLabels: { en: "English", ru: "Русский" }, default: "en" },
    oneLine: {
      type: "boolean",
      label: "The whole composer in one line",
      description:
        "In a chat, +, the microphone and Send move into the text line, and the row below disappears. The “AI” button in that line opens the model, the permission mode and the context. The project, the folder and the branch are in the Info tab of the side panel.",
      default: false,
    },
    reviewers: {
      type: "string",
      label: "Review by other models (JSON)",
      description:
        "Models that can review a chat, started from the “AI” panel. Each checks the work in a child thread of its own. The format is in the README of the plugin. Empty: the panel has no such row.",
      experimental_multiline: true,
      default: "",
    },
  });
  reviews(bb, async () => {
    const { reviewers, language } = await settings.get();
    const words = stringsFor(language);
    return { reviewers: parseReviewers(reviewers, words), words };
  });
}
