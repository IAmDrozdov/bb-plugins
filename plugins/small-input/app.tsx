// Small Input: the message field is as tall as its text and folds when the user leaves it; on request the whole composer of
// a chat is one line.
import { definePluginApp, experimental_THREAD_INFO_ROW_GROUPS as INFO } from "@get-bb/plugin-sdk/app";
import { AI_CSS, AiButton, UsageRow } from "./ai-button";
import { foldFields } from "./fold";
import { CSS, watchFields } from "./lines";
import { ONE_LINE, ONE_LINE_CSS } from "./one-line";
import { REVIEW_CSS } from "./review";

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "lines",
    mount: () => {
      const style = document.createElement("style");
      style.textContent = CSS + ONE_LINE_CSS + AI_CSS + REVIEW_CSS;
      document.head.append(style);
      const stop = watchFields();
      return () => {
        stop();
        style.remove();
        document.documentElement.removeAttribute(ONE_LINE);
      };
    },
  });
  app.contentScripts.register({ id: "fold", mount: foldFields });
  // Not for the header: it is the slot that is there for every open chat. The button goes into the message line.
  app.slots.experimental_threadHeaderRow({ id: "ai", component: AiButton });
  app.slots.experimental_threadInfoRow({ id: "context", group: INFO.environment, component: UsageRow });
});
