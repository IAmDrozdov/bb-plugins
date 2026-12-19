// Background Tasks frontend: rows in the sidebar tree, the task tab, and the fallback badge.
import { definePluginApp, experimental_useSidebarThreads, type ExperimentalThreadTabProps } from "@get-bb/plugin-sdk/app";
import { BackgroundBadge } from "./badge";
import { TaskTabOpener } from "./open-request";
import { SidebarTasks } from "./sidebar-rows";
import { TaskTab } from "./task-tab";

/** The panel's launcher shows only on a thread with background work. */
function useHasBackgroundWork({ threadId }: ExperimentalThreadTabProps): boolean {
  const { threads } = experimental_useSidebarThreads();
  const thread = threads.find((each) => each.id === threadId);
  return thread !== undefined && thread.activity.backgroundCommands + thread.activity.backgroundAgents > 0;
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "sidebar-tasks", component: SidebarTasks });
  app.slots.experimental_threadHeaderRow({ id: "task-tab-opener", component: TaskTabOpener });
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "action",
    id: "task",
    title: "Фоновые задачи",
    icon: "Terminal",
    tooltip: "Фоновые команды и агенты треда",
    layout: "flush",
    useVisible: useHasBackgroundWork,
    component: TaskTab,
  });
  app.slots.experimental_threadRowMetadata({ id: "background", order: 20, component: BackgroundBadge });
});
