// Start Presets frontend: the New thread screen sections and the sidebar additions.
import { useEffect, useState } from "react";
import { definePluginApp, experimental_THREAD_ACTION_GROUPS as GROUPS, useComposer, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ActiveChats } from "./active-view";
import { applyCommand } from "./draft";
import { Legend } from "./legend";
import { NotifyCard } from "./notify-view";
import { useReadyToggle } from "./ready";
import type { Overview, rpcContract, Start } from "./server";
import { Sidebar } from "./sidebar";
import { UsageRows } from "./usage-line";

// Module scope: switching the project remounts this section.
let lastApplied = "";

function StartPresets() {
  const rpc = useRpc<typeof rpcContract>();
  const composer = useComposer();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    rpc.call("overview").then(
      (result) => live && setOverview(result),
      (cause: unknown) => live && setError(cause instanceof Error ? cause.message : String(cause)),
    );
    return () => {
      live = false;
    };
  }, [rpc]);

  const apply = async (start: Start) => {
    const environmentProviderId = start.personal ? "personal-workspace" : "project-checkout";
    setBusy(true);
    try {
      composer.replace((draft) => applyCommand(draft, start.command, lastApplied));
      lastApplied = start.command;
      const settled = await composer.setSelection({
        projectId: start.projectId,
        environment: { type: "provider", environmentProviderId, inputs: null },
        providerId: start.providerId,
        model: start.model,
        permissionMode: start.permissionMode,
      });
      const { environment } = settled;
      if (environment?.type !== "provider" || environment.environmentProviderId !== environmentProviderId)
        toast.warning("bb выбрал другое окружение. Проверьте его перед отправкой.");
      else if (settled.permissionMode !== start.permissionMode)
        toast.warning("bb выбрал другой режим прав. Проверьте его перед отправкой.");
      composer.focus();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  if (error !== null)
    return (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    );
  if (overview === null) return <p className="text-sm text-muted-foreground">Загружаю…</p>;

  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm [overflow-wrap:anywhere]">
      {overview.groups.length === 0 && overview.problems.length === 0 && (
        <p className="text-muted-foreground">Пресетов пока нет. Добавьте их в настройках плагина Start Presets.</p>
      )}
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card empty:hidden">
        {overview.groups.map((group) => (
          <li key={group.name} data-selected={group.presets.some(({ start }) => start.projectId === composer.selection?.projectId)}
              className="data-[selected=true]:bg-timeline-accent/10 data-[selected=true]:[&>span]:text-file-accent flex flex-wrap items-center gap-2 px-2 py-2 md:flex-nowrap md:gap-4 md:px-4 md:py-3">
            <span className="min-w-0 flex-1 font-medium max-md:basis-20 max-md:text-[13px] md:truncate" title={group.name}>
              {group.name}
            </span>
            <div className="flex min-w-0 flex-wrap justify-end gap-1.5 md:gap-2">
              {group.presets.map((preset) => (
                <Button
                  key={preset.label}
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="px-3.5 text-sm font-normal max-md:h-auto max-md:min-h-11 max-md:max-w-full max-md:whitespace-normal max-md:px-2 max-md:text-[13px] pointer-coarse:min-h-11"
                  disabled={busy}
                  onClick={() => void apply(preset.start)}
                >
                  {preset.label}
                </Button>
              ))}
            </div>
          </li>
        ))}
      </ul>

      {overview.problems.map((problem) => (
        <p key={problem} role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ))}
    </div>
  );
}

const MARK = "Готово к пушу";
const UNMARK = "Снять «Готово к пушу»";

export default definePluginApp((app) => {
  // Sections keep this order, so the limits sit right under the composer.
  app.slots.homepageSection({ id: "usage", title: "Лимиты провайдера", component: UsageRows });
  app.slots.homepageSection({ id: "active", title: "Активные чаты", component: ActiveChats });
  app.slots.homepageSection({ id: "start-presets", title: "Быстрый старт", component: StartPresets });
  app.slots.experimental_appOverlay({ id: "sidebar", component: Sidebar });
  // The one way to set or clear the mark: nothing sets it by itself.
  app.slots.experimental_threadAction({
    id: "ready",
    title: MARK,
    icon: "GitPullRequestArrow",
    group: GROUPS.state,
    order: 90,
    useData: useReadyToggle,
    item: ({ thread, data }) => {
      if (thread.isHidden) return null;
      const on = data.ready.has(thread.id);
      return { label: on ? UNMARK : MARK, icon: on ? "ArrowTurnBackward" : "GitPullRequestArrow", run: () => data.set([thread.id], !on) };
    },
    experimental_bulkItem: ({ threads, data }) => {
      const ids = threads.filter((thread) => !thread.isHidden).map((thread) => thread.id);
      if (ids.length === 0) return null;
      const on = ids.every((id) => data.ready.has(id));
      return { label: on ? UNMARK : MARK, icon: on ? "ArrowTurnBackward" : "GitPullRequestArrow", run: () => data.set(ids, !on) };
    },
  });
  app.experimental_sidebarFooter.register({ kind: "disclosure", id: "notify", label: "Уведомления", icon: "BellDot", component: NotifyCard });
  app.experimental_sidebarFooter.register({ kind: "disclosure", id: "legend", label: "Что значат значки", icon: "Info", component: Legend });
});
