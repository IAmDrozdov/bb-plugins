// Background Tasks frontend: rows in the sidebar tree, the task tab, and the fallback badge.
import { definePluginApp, experimental_useSidebarThreads, useSettings, type ExperimentalThreadTabProps } from "@get-bb/plugin-sdk/app";
import { BackgroundBadge } from "./badge";
import { TaskTabOpener, taskTab } from "./open-request";
import { SidebarTasks } from "./sidebar-rows";
import { LANGUAGES, stringsFor, type Language } from "./strings";
import { HIDE_CARD_CSS } from "./strip-links";
import { TaskTab } from "./task-tab";
import { useStrings } from "./use-strings";

/** The panel's launcher shows only on a thread with background work, and only in the chosen language. */
const launcherIn = (language: Language) =>
  function useLauncher({ threadId }: ExperimentalThreadTabProps): boolean {
    const chosen = useStrings().language === language;
    const { threads } = experimental_useSidebarThreads();
    const thread = threads.find((each) => each.id === threadId);
    return chosen && thread !== undefined && thread.activity.backgroundCommands + thread.activity.backgroundAgents > 0;
  };

/** One style for all of bb, so a card is hidden from its first frame in every pane. */
function CardHider() {
  return useSettings().values?.hideCard === true ? <style>{HIDE_CARD_CSS}</style> : null;
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "card-hider", component: CardHider });
  app.slots.experimental_appOverlay({ id: "sidebar-tasks", component: SidebarTasks });
  app.slots.experimental_threadHeaderRow({ id: "task-tab-opener", component: TaskTabOpener });
  for (const language of LANGUAGES) {
    const t = stringsFor(language);
    app.slots.experimental_tab({
      ...taskTab(language),
      title: t.tabTitle,
      icon: "Terminal",
      tooltip: t.tabHint,
      layout: "flush",
      useVisible: launcherIn(language),
      component: TaskTab,
    });
  }
  app.slots.experimental_threadRowMetadata({ id: "background", order: 20, component: BackgroundBadge });
});
