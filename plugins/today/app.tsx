// Dashboard frontend: one navigation page with the day's todos, report drafts, the user's open PRs, token usage and the system.
import { useEffect, useState } from "react";
import { definePluginApp, useRealtime, useRpc, type ExperimentalBadge } from "@get-bb/plugin-sdk/app";
import "./mobile.css";
import { useBecameVisible, useLoad } from "./live";
import { OptimizeHint } from "./optimize-hint";
import { PullRequestsCard } from "./prs-card";
import { ScrollPage, TabbedSection, useStored } from "./section";
import type { rpcContract } from "./server";
import { ReportCard, secondReport, STANDUP } from "./report-card";
import { SystemSection } from "./system-card";
import { TodosCard } from "./todos-card";
import { UsageCard } from "./usage-card";

const weekday = new Intl.DateTimeFormat("ru-RU", { weekday: "long" });
const dayAndMonth = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" });

function TodayPage() {
  // A page left open overnight shows the new date once it is looked at again.
  const [date, setDate] = useState(() => new Date());
  useBecameVisible(() => setDate(new Date()));
  const rpc = useRpc<typeof rpcContract>();
  // The last known name is kept on the page, so the tab does not pop in on every visit.
  const [second, setSecond] = useStored("today.secondReport", "");
  const { data: report } = useLoad(() => rpc.call("second_report_get"));
  useEffect(() => {
    if (report !== null) setSecond(report.title ?? "");
  }, [report]);

  return (
    <ScrollPage>
      <div className="today-page mx-auto box-border w-full max-w-6xl px-5 pb-12 pt-8 md:px-10 md:pt-10">
        <header className="mb-8">
          <p className="text-sm text-muted-foreground first-letter:uppercase">{weekday.format(date)}</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">{dayAndMonth.format(date)}</h1>
        </header>
        <div className="flex flex-col gap-6">
          <TabbedSection
            id="day"
            title="Задачи и отчёты"
            panelClassName="lg:min-h-60"
            tabs={[
              { title: "Задачи на день", content: <TodosCard /> },
              { title: "Стендап", content: <ReportCard label={STANDUP} /> },
              ...(second === "" ? [] : [{ title: second, content: <ReportCard label={secondReport(second)} /> }]),
            ]}
          />
          <PullRequestsCard />
          <UsageCard />
          <SystemSection />
        </div>
      </div>
    </ScrollPage>
  );
}

/** "3 задачи": the Russian plural for a count. */
function tasks(count: number): string {
  const tens = count % 100;
  const ones = count % 10;
  if (tens >= 11 && tens <= 14) return `${count} задач`;
  if (ones === 1) return `${count} задача`;
  if (ones >= 2 && ones <= 4) return `${count} задачи`;
  return `${count} задач`;
}

/** The navigation badge: how many of the day's todos are still open. */
function useOpenTodosBadge(): ExperimentalBadge | null {
  const rpc = useRpc<typeof rpcContract>();
  const { data, reload } = useLoad(() => rpc.call("todos_list", { day: null }));
  useRealtime("todos-changed", () => void reload());
  const open = data?.todos.filter((todo) => !todo.done).length ?? 0;
  return open === 0 ? null : { count: open, label: `${tasks(open)} на сегодня` };
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "today",
    title: "Dashboard",
    icon: "Calendar",
    path: "today",
    component: TodayPage,
    experimental_useBadge: useOpenTodosBadge,
  });
  app.slots.experimental_appOverlay({ id: "optimize-hint", component: OptimizeHint });
});
