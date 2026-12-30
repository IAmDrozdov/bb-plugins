// Agent Browsers: a page with the live screen of the agents' browsers, and what an agent waits for at the top right of its thread.
import { definePluginApp, type ExperimentalBadge } from "@get-bb/plugin-sdk/app";
import "./app.css";
import { ScreenPage } from "./screen-page";
import { RailToDos, RowToDos } from "./to-dos";
import { useBrowsers } from "./use-browsers";

function useHelpBadge(): ExperimentalBadge | null {
  const { state } = useBrowsers();
  const count = state?.help.length ?? 0;
  return count === 0 ? null : { count, tone: "warning", label: "Агент ждёт тебя в браузере" };
}

export default definePluginApp((app) => {
  app.slots.navPanel({ id: "screen", title: "Браузеры агентов", icon: "Globe", path: "screen", component: ScreenPage, experimental_useBadge: useHelpBadge });
  app.slots.experimental_threadRail({ id: "to-dos", order: 0, component: RailToDos });
  app.slots.experimental_threadHeaderRow({ id: "to-dos", component: RowToDos });
});
