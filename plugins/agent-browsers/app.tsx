// Agent Browsers: a page with the live screen of the agents' browsers, and what an agent waits for at the top right of its thread.
import { definePluginApp, type ExperimentalBadge } from "@get-bb/plugin-sdk/app";
import "./app.css";
import { SideTab } from "./link-tab";
import { ScreenPage } from "./screen-page";
import { RailToDos, RowToDos } from "./to-dos";
import { useBrowsers } from "./use-browsers";
import { useStrings } from "./use-strings";

function useHelpBadge(): ExperimentalBadge | null {
  const { state } = useBrowsers();
  const t = useStrings();
  const count = state?.help.length ?? 0;
  return count === 0 ? null : { count, tone: "warning", label: t.waits };
}

export default definePluginApp((app) => {
  app.slots.navPanel({ id: "screen", title: "Agent Browsers", icon: "Globe", path: "screen", component: ScreenPage, experimental_useBadge: useHelpBadge });
  app.slots.experimental_tab({ id: "link", title: "Agent Browsers", icon: "Globe", context: { kind: "thread" }, availability: "action", component: SideTab, layout: "flush" });
  app.slots.experimental_threadRail({ id: "to-dos", order: 0, component: RailToDos });
  app.slots.experimental_threadHeaderRow({ id: "to-dos", component: RowToDos });
});
