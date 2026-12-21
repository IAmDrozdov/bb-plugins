// «Токены и лимиты»: tokens and the estimated share of the weekly limit by day and session, refreshed by hand.
import { useEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { shiftDay } from "./day";
import { HeatCalendar } from "./heat-calendar";
import { MEASURES, type Measure } from "./heat";
import { message, useLoad } from "./live";
import { Placeholder, Problem, Section, Segmented, useStored } from "./section";
import type { Provider, rpcContract, UsageView } from "./server";
import { useOpenSession } from "./session-link";
import { createUsageChart, type ChartEntity, type UsageChart } from "./usage-chart";

const PROVIDERS: { id: Provider; title: string }[] = [
  { id: "claude-code", title: "Claude Code" },
  { id: "codex", title: "Codex" },
];
const VIEWS = { chart: "По дням", heat: "Календарь" };
const clock = new Intl.DateTimeFormat("ru", { hour: "2-digit", minute: "2-digit" });
const resetDay = new Intl.DateTimeFormat("ru", { weekday: "short", day: "numeric", month: "short" });

/** The line under the title: progress, or when the data was read and the limit as it stood then. */
function note(data: UsageView | null): string | null {
  if (data === null) return null;
  if (data.refreshing !== null) {
    const { done, total } = data.refreshing;
    return total > 0 ? `Читаю логи… ${Math.min(99, Math.floor((done / total) * 100))}%` : "Читаю логи…";
  }
  if (data.refreshedAt === null) return "Ещё не обновлялось";
  const parts = [`обновлено в ${clock.format(data.refreshedAt)}`];
  if (data.limit !== null)
    parts.push(`неделя ${Math.round(data.limit.usedPercent)}%, сброс ${resetDay.format(data.limit.resetsAt)}`);
  return parts.join(" · ");
}

export function UsageCard({ className }: { className?: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const [providerValue, setProvider] = useStored("today.usage.provider", "claude-code");
  const provider: Provider = providerValue === "codex" || providerValue === "claude-second" ? providerValue : "claude-code";
  const [metric, setMetric] = useStored("today.usage.metric", "pct");
  const [to, setTo] = useState<string | null>(null);
  const { data, error, reload } = useLoad(() => rpc.call("usage_view", { provider, to }), `${provider}:${to ?? ""}`);
  const providers = data?.second ? [...PROVIDERS, { id: "claude-second" as const, title: data.second }] : PROVIDERS;
  const providerTitle = providers.find((item) => item.id === provider)?.title ?? "Claude Code";
  // The second account's tab went away with its setting.
  useEffect(() => {
    if (data?.provider === "claude-second" && data.second === null) setProvider("claude-code");
  }, [data]);
  const [viewValue, setView] = useStored("today.usage.view", "chart");
  const heatShown = viewValue === "heat";
  const [measureValue, setMeasure] = useStored("today.usage.heat", "tokens");
  const measure: Measure = MEASURES.find((item) => item.id === measureValue)?.id ?? "tokens";
  const { data: heatData, error: heatError, reload: reloadHeat } = useLoad(
    () => (heatShown ? rpc.call("usage_heat", { provider }) : Promise.resolve(null)),
    `${provider}:${heatShown}`,
  );
  // The calendar of the provider chosen before stays out while the new one loads.
  const heat = heatData?.provider === provider ? heatData : null;
  /** A day clicked in the calendar, opened once the chart has its range. */
  const opening = useRef<{ day: string; to: string | null } | null>(null);
  // Progress does not change chart data. Fetch the full view only at completion.
  const [progress, setProgress] = useState<UsageView["refreshing"]>(null);
  useEffect(() => { setProgress(null); }, [data]);
  useRealtime("usage-changed", (payload) => {
    if (payload && typeof payload === "object" && "done" in payload && "total" in payload &&
        typeof payload.done === "number" && typeof payload.total === "number") {
      setProgress({ done: payload.done, total: payload.total });
    } else {
      setProgress(null);
      void reload();
      void reloadHeat();
    }
  });
  const open = useOpenSession();
  const [failedLink, setFailedLink] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);

  const chartRoot = useRef<HTMLDivElement | null>(null);
  const chart = useRef<UsageChart | null>(null);
  // The chart's callbacks read the newest render's values.
  const latest = useRef({ data, open, setTo, setMetric });
  latest.current = { data, open, setTo, setMetric };

  useEffect(() => {
    const root = chartRoot.current;
    if (root === null) return;
    const created = createUsageChart(root, {
      onOpen(id) {
        const entity = latest.current.data?.entities.find((candidate) => candidate.id === id);
        if (entity === undefined) return;
        setFailedLink(
          latest.current.open({ threadId: entity.threadId, providerId: entity.providerId, sessionId: entity.sessionId }),
        );
      },
      onShift(delta) {
        const shown = latest.current.data;
        if (shown === null) return;
        const next = shiftDay(shown.to, delta * 7);
        latest.current.setTo(next >= shown.today ? null : next);
      },
      onMetric(tokens) {
        latest.current.setMetric(tokens ? "tokens" : "pct");
      },
    });
    chart.current = created;
    return () => {
      created.destroy();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    if (data === null || chart.current === null) return;
    const entities = new Map<string, ChartEntity>(
      data.entities.map((entity) => [entity.id, { name: entity.name, short: entity.short, app: entity.app ?? "" }]),
    );
    chart.current.update(
      { key: `${data.provider}:${data.from}`, days: data.days, entities, today: data.today, canForward: data.to < data.today },
      metric === "tokens",
    );
    const wanted = opening.current;
    if (heatShown || wanted === null || data.provider !== provider || data.to !== (wanted.to ?? data.today)) return;
    opening.current = null;
    chart.current.open(wanted.day);
  }, [data, metric, heatShown, provider]);

  const openDay = (day: string) => {
    const end = shiftDay(day, 6);
    const next = heat === null || end >= heat.today ? null : end;
    opening.current = { day, to: next };
    setTo(next);
    setView("chart");
  };

  const refresh = () => {
    setStartError(null);
    rpc.call("usage_refresh", null).then(
      () => void reload(),
      (cause: unknown) => setStartError(message(cause)),
    );
  };

  const empty = data !== null && data.days.every((day) => day.tokens === 0);
  const refreshing = progress !== null || data?.refreshing != null;
  return (
    <Section
      title="Токены и лимиты"
      note={note(data && progress ? { ...data, refreshing: progress } : data)}
      className={className}
      actions={
        <>
          <Segmented
            title="Провайдер"
            className="today-providers"
            tabs={providers.map((item) => item.title)}
            active={providerTitle}
            onChoose={(title) => {
              setProvider(providers.find((item) => item.title === title)?.id ?? "claude-code");
              setTo(null);
            }}
          />
          <Button variant="ghost" size="sm" disabled={refreshing} onClick={refresh}>
            <Icon name="ArrowReloadHorizontal" className="size-4" />
            Обновить
          </Button>
        </>
      }
    >
      {error === null ? null : <Problem>Не удалось прочитать расход: {error}</Problem>}
      {data?.error == null ? null : <Problem>Обновление не удалось: {data.error}</Problem>}
      {startError === null ? null : <Problem>Не удалось начать обновление: {startError}</Problem>}
      {failedLink === null ? null : (
        <Problem>
          bb не смог открыть приложение. Ссылка: <code className="select-all">{failedLink}</code>
        </Problem>
      )}
      {data === null && error === null ? <Placeholder>Загружаю…</Placeholder> : null}
      {data !== null && data.refreshedAt === null ? (
        <Placeholder>
          {refreshing
            ? "Первое чтение логов Claude Code и Codex: около минуты."
            : "Нажмите «Обновить»: первое чтение логов Claude Code и Codex займёт около минуты."}
        </Placeholder>
      ) : null}
      {data !== null && data.refreshedAt !== null ? (
        <div className="today-usage-views flex flex-wrap items-center justify-between gap-2">
          <Segmented
            title="Вид"
            tabs={Object.values(VIEWS)}
            active={heatShown ? VIEWS.heat : VIEWS.chart}
            onChoose={(title) => setView(title === VIEWS.heat ? "heat" : "chart")}
          />
          {heatShown ? (
            <Segmented
              title="Что считать"
              tabs={MEASURES.map((item) => item.title)}
              active={MEASURES.find((item) => item.id === measure)!.title}
              onChoose={(title) => setMeasure(MEASURES.find((item) => item.title === title)?.id ?? "tokens")}
            />
          ) : null}
        </div>
      ) : null}
      {heatShown && heatError !== null ? <Problem>Не удалось прочитать календарь: {heatError}</Problem> : null}
      {heatShown && heat !== null && data !== null && data.refreshedAt !== null ? (
        <>
          <HeatCalendar key={provider} data={heat} measure={measure} onOpen={openDay} />
          {measure === "messages" && heat.days.some((day) => day.detail === null) ? (
            <p className="text-xs text-muted-foreground">
              Часть дней ещё без сообщений: нажмите «Обновить», логи перечитаются один раз.
            </p>
          ) : null}
        </>
      ) : null}
      {!heatShown && data !== null && data.refreshedAt !== null && empty && !refreshing ? (
        <Placeholder>За эти дни сессий {providerTitle} нет.</Placeholder>
      ) : null}
      <div className="today-chart min-w-0" hidden={heatShown || data === null || data.refreshedAt === null || empty}>
        <div ref={chartRoot} />
      </div>
    </Section>
  );
}
