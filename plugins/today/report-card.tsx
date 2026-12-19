// Each report tab loads its own draft and only starts a thread on click.
import { useEffect, useState } from "react";
import { Markdown, useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { ActivityMotion } from "@/components/ui/activity-motion";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { message, useLoad } from "./live";
import { Placeholder, Problem, Section } from "./section";
import type { rpcContract } from "./server";

const clock = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
const POLL_MS = 5000;
/** A run usually takes about a minute; after this long the page offers to start over. */
export const RESTART_AFTER_MS = 3 * 60_000;

/** The current time, ticking every second while `active`. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** m:ss */
function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

interface ReportLabel {
  kind: "standup" | "second";
  title: string;
  note: string;
  name: string;
  draft: string;
  channel: string;
}
export const STANDUP: ReportLabel = {
  kind: "standup",
  title: "Стендап",
  note: "Рабочие сессии за вчера и планы на сегодня",
  name: "стендап",
  draft: "черновик стендапа",
  channel: "standup-changed",
};
/** The second report as the settings name it. */
export const secondReport = (title: string): ReportLabel => ({
  kind: "second",
  title,
  note: "Итоги и приоритеты с прошлого отчёта",
  name: `отчёт «${title}»`,
  draft: `черновик отчёта «${title}»`,
  channel: "second-report-changed",
});

export function ReportCard({ label }: { label: ReportLabel }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const { data, error, reload, setData, setError } = useLoad(async () => ({
    draft: label.kind === "standup"
      ? (await rpc.call("standup_get")).standup
      : (await rpc.call("second_report_get")).report,
  }));
  useRealtime(label.channel, () => void reload());
  const [starting, setStarting] = useState(false);

  const draft = data?.draft ?? null;
  const running = draft?.status === "running";
  const now = useNow(running);

  // A prompt answered in the thread sends no signal, and a signal can be missed: a run is also re-read on a timer.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [running, reload]);

  const run = async (restart: boolean) => {
    if (starting) return;
    setStarting(true);
    try {
      const next = label.kind === "standup"
        ? (await rpc.call("standup_run", { restart })).standup
        : (await rpc.call("second_report_run", { restart })).report;
      setData({ draft: next });
      setError(null);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setStarting(false);
    }
  };

  const note =
    draft === null
      ? label.note
      : draft.status === "done" && draft.finishedAt !== null
        ? `Собран в ${clock.format(draft.finishedAt)}`
        : draft.status === "running"
          ? "Собирается…"
          : "Не собрался";

  return (
    <Section
      title={label.title}
      note={note}
      actions={
        draft === null ? null : (
          <>
            <Button variant="ghost" size="sm" onClick={() => navigate.toThread(draft.threadId)}>
              <Icon name="MessageSquare" className="size-4" />
              Тред
            </Button>
            {running ? null : (
              <Button variant="ghost" size="sm" disabled={starting} onClick={() => void run(false)}>
                <Icon name="ArrowReloadHorizontal" className="size-4" />
                Обновить
              </Button>
            )}
          </>
        )
      }
    >
      {error === null ? null : <Problem>{error}</Problem>}
      {data === null ? (
        error === null ? (
          <Placeholder>Загружаю…</Placeholder>
        ) : null
      ) : draft === null ? (
        <Placeholder>
          <span>Здесь появится {label.draft}.</span>
          <Button disabled={starting} onClick={() => void run(false)}>
            <Icon name="Play" className="size-4" />
            Собрать {label.name}
          </Button>
        </Placeholder>
      ) : draft.status === "running" ? (
        <Placeholder>
          <span className="flex items-center gap-2">
            <ActivityMotion motion="spin" icon="Spinner" className="size-4" aria-hidden />
            Собираю {label.name}… <span className="tabular-nums">{duration(now - draft.startedAt)}</span>
          </span>
          {draft.waiting ? (
            <>
              <span className="text-foreground">Тред ждёт вашего ответа.</span>
              <Button variant="outline" size="sm" onClick={() => navigate.toThread(draft.threadId)}>
                Открыть тред
              </Button>
            </>
          ) : null}
          {now - draft.startedAt > RESTART_AFTER_MS ? (
            <Button variant="outline" size="sm" disabled={starting} onClick={() => void run(true)}>
              Начать заново
            </Button>
          ) : null}
        </Placeholder>
      ) : draft.status === "failed" ? (
        <Placeholder>
          <span className="text-destructive">{draft.error ?? `Не получилось собрать ${label.name}.`}</span>
          <Button variant="outline" size="sm" disabled={starting} onClick={() => void run(false)}>
            Повторить
          </Button>
        </Placeholder>
      ) : (
        <div className="text-sm leading-6">
          <Markdown content={draft.text ?? ""} />
        </div>
      )}
    </Section>
  );
}
