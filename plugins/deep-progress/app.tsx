import { memo, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS as groups,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "./components/ui/dialog";
import { Icon } from "./components/ui/icon";
import { AnimatedHeight } from "./motion";
import type { rpcContract } from "./server";
import type { Entry, Report } from "./schema";
import { layout, overview } from "./tree";
import { reliability } from "./assessment";
import { Advisor, AiPanel, AiShortcut, AiTime } from "./ai";
import { Readiness } from "./readiness";
import { brief, labels, progressIcon, span, stepNames, when, type Open } from "./view";
import "./app.css";

let target: string | null = null;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function show(id: string | null) {
  target = id;
  for (const listener of listeners) listener();
}

function Details({ row, parent, open }: { row: Entry; parent?: string; open: Open }) {
  const plan = row.plan;
  return (
    <div className="dp-details">
      {parent && <div>Родитель · {parent}</div>}
      {row.start && (
        <div>
          Ход с {when(row.start)}
          {row.end ? " до " + when(row.end) : ""}
          {row.turnBy === "notice" ? " · начат уведомлением, а не запросом" : ""}
        </div>
      )}
      {row.action && row.actionAt && (
        <div>
          <time>{when(row.actionAt)}</time>
          {row.reason === "Выполняется" ? "Выполняется" : "Последний инструмент"} · {row.action}
        </div>
      )}
      {row.message && row.messageAt && (
        <button
          className="dp-said"
          disabled={row.messageSeq === null}
          title={row.messageSeq === null ? "Ответ ещё пишется" : "Открыть это сообщение"}
          onClick={() => row.messageSeq !== null && open(row.id, row.messageSeq)}
        >
          <span>
            <time>{when(row.messageAt)}</time>
            Агент · {row.message}
          </span>
          {row.messageSeq !== null && <Icon name="ArrowUpRight" className="size-3.5" />}
        </button>
      )}
      {row.questions.length > 0 && (
        <button
          className="dp-said"
          disabled={row.questionsSeq === null}
          onClick={() => row.questionsSeq !== null && open(row.id, row.questionsSeq)}
        >
          <span>Агент ждёт ответа · {row.questions.join(" · ")}</span>
          {row.questionsSeq !== null && <Icon name="ArrowUpRight" className="size-3.5" />}
        </button>
      )}
      {row.background.map((task, i) => (
        <div key={i}>В фоне · {task}</div>
      ))}
      {plan.length > 0 && (
        <>
          <div>
            {row.planOld && row.planAt ? "План агента из хода от " + when(row.planAt) : "План агента"}
          </div>
          <ol aria-label="Последний план агента">
            {plan.map((step, i) => (
              <li key={i} data-status={step.status}>
                <Icon name={progressIcon[step.status]} className="size-3.5" />
                <span className="sr-only">{stepNames[step.status]}</span>
                {step.text}
              </li>
            ))}
          </ol>
        </>
      )}
      {row.estimate && (
        <div>Оценка по медиане длительности шагов этого плана. Измерено шагов · {row.estimate.samples}</div>
      )}
      {row.partial && <div>Часть событий не прочитана: сводка может быть неполной.</div>}
    </div>
  );
}

const ThreadRow = memo(function ThreadRow({
  row,
  parent,
  depth,
  open,
  elapsed,
  grouped,
}: {
  row: Entry;
  parent?: string;
  depth: number;
  open: Open;
  elapsed: string;
  grouped: boolean;
}) {
  const [expanded, toggle] = useState(false);
  const [label, icon] = labels[row.state];
  const { source, text } = brief(row, grouped);
  const done = row.plan.filter((s) => s.status === "completed").length;
  return (
    <article
      className="dp-card"
      data-state={row.state}
      style={{ marginInlineStart: Math.min(depth, 4) * 12 }}
    >
      <div className="dp-bar">
        <button
          className="dp-toggle"
          aria-label={row.title + " · " + label}
          aria-expanded={expanded}
          onClick={() => toggle(!expanded)}
        >
          <span className="dp-name">
            <b title={row.title}>{row.title}</b>
            <Icon name="ChevronDown" className="size-3.5 dp-arrow" />
          </span>
          <span className="dp-state">
            <Icon name={icon} className="size-3.5" />
            {label}
          </span>
        </button>
        <button
          className="dp-go"
          aria-label={"Открыть тред «" + row.title + "»"}
          onClick={() => open(row.id)}
        >
          <Icon name="ArrowUpRight" className="size-4" />
        </button>
      </div>
      {text && (
        <div className="dp-brief" title={text}>
          {source && <span className="dp-source-tag">{source} · </span>}
          {text}
        </div>
      )}
      <div className="dp-meta">
        {row.archived && <span>Архив</span>}
        {row.hidden && <span>Скрытый</span>}
        {row.plan.length > 0 && (
          <span className="dp-steps" data-old={row.planOld || undefined}>
            <span className="dp-track">
              <i style={{ width: (100 * done) / row.plan.length + "%" }} />
            </span>
            {row.planOld ? "План прошлого хода" : "План"} · {done} из {row.plan.length}
          </span>
        )}
        {row.stale && <span role="alert">Данные устарели</span>}
        {elapsed && <span>Идёт {elapsed}</span>}
        {row.estimate && (
          <span className="dp-forecast">
            Конец плана ≈ {when(row.estimate.at)} · надёжность {reliability(row.estimate)}
          </span>
        )}
        {row.state !== "unknown" && !grouped && <span>Событие · {when(row.last)}</span>}
        {!expanded && row.state === "working" && !row.estimate && (
          <AiShortcut row={row} expand={() => toggle(true)} />
        )}
      </div>
      <AnimatedHeight className="dp-fold" collapsed={!expanded}>
        <Details row={row} parent={parent} open={open} />
        {expanded && <AiPanel row={row} />}
      </AnimatedHeight>
    </article>
  );
});

function Progress({ threadId }: { threadId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const nav = useBbNavigate();
  const open = useCallback<Open>(
    (id, messageSeq) => {
      show(null);
      nav.toThread(id, messageSeq === undefined ? undefined : { messageSeq });
    },
    [nav],
  );
  const [data, set] = useState<Report>();
  const [failed, fail] = useState(false);
  const [revision, retry] = useState(0);
  const [all, expand] = useState(false);
  const [focus, choose] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let disposed = false,
      reading = false,
      timer: ReturnType<typeof setTimeout>;
    async function update() {
      clearTimeout(timer);
      if (disposed || document.hidden || reading) return;
      reading = true;
      setBusy(true);
      let delay = 8000;
      try {
        const next = await rpc.call("progress", { threadId, history: all });
        if (disposed) return;
        delay = next.pending
          ? 700
          : next.rows.some((r) => r.state === "working" || r.state === "queued")
            ? 5000
            : 15000;
        set((previous) => {
          const old = new Map(previous?.rows.map((r) => [r.id, r]));
          return {
            ...next,
            rows: next.rows.map((r) => {
              const prior = old.get(r.id);
              return prior && JSON.stringify(r) === JSON.stringify(prior) ? prior : r;
            }),
          };
        });
        fail(false);
      } catch {
        if (!disposed) fail(true);
      } finally {
        reading = false;
        if (!disposed) {
          setBusy(false);
          if (!document.hidden) timer = setTimeout(update, delay);
        }
      }
    }
    void update();
    document.addEventListener("visibilitychange", update);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [rpc, threadId, revision, all]);
  const tree = data && layout(data.rows);
  const selected = focus && tree?.byId.get(focus);
  const summary = data && overview(data);
  const render = ({ row, depth }: { row: Entry; depth: number }) => (
    <ThreadRow
      key={row.id}
      row={row}
      depth={depth}
      open={open}
      grouped={!!summary?.commonFailure && !row.archived && row.state === "failed"}
      elapsed={
        data && row.state === "working" && row.start && !row.end && !row.stale
          ? span(data.at - row.start)
          : ""
      }
      parent={depth > 1 ? tree?.byId.get(row.parent ?? "")?.title : undefined}
    />
  );
  return (
    <AiTime.Provider value={failed ? null : (data?.at ?? null)}>
      <section className="dp">
        <div className="dp-switch" role="group" aria-label="Режим просмотра">
          <button aria-pressed={!focus} onClick={() => choose(null)}>
            Ход работы
          </button>
          <button aria-pressed={!!focus} onClick={() => choose(focus ?? threadId)}>
            Готовность
          </button>
        </div>
        <div className="dp-info">
          <div>
            <strong>{summary?.title ?? (failed ? "Данные недоступны" : "Читаю события…")}</strong>
            {summary?.commonFailure && (
              <div>
                {summary.commonFailure.reason} · {when(summary.commonFailure.last)}
              </div>
            )}
            {summary?.estimate && <div>Самый долгий из текущих планов ≈ до {when(summary.estimate)}</div>}
          </div>
          <button
            className="dp-refresh"
            disabled={busy}
            onClick={() => retry((n) => n + 1)}
            aria-label="Обновить"
          >
            {data && new Date(data.at).toLocaleTimeString("ru")}
            <Icon name="ArrowReloadHorizontal" className="size-3.5" />
          </button>
        </div>
        {failed && <div role="alert">Не удалось обновить. Повторю автоматически.</div>}
        {data && data.missing > 0 && <div role="alert">Нет доступа к части тредов · {data.missing}</div>}
        {data && data.pending > 0 && <div role="status">Загружаю события · {data.pending}</div>}
        <AnimatedHeight>
          {focus &&
            data &&
            tree &&
            (selected ? (
              <Readiness
                key={selected.id}
                data={data}
                row={selected}
                rows={[...tree.main, ...tree.history]}
                choose={choose}
                open={open}
                revision={revision}
                failed={failed}
              />
            ) : (
              <button className="dp-more" onClick={() => choose(threadId)}>
                Ветка недоступна. К основному треду
              </button>
            ))}
          {!focus && tree && (
            <>
              <div className="dp-list">{tree.main.map(render)}</div>
              {tree.history.length > 0 && (
                <button className="dp-more" onClick={() => expand(!all)} aria-expanded={all}>
                  <Icon name="ChevronDown" className="size-3.5 dp-arrow" />
                  {all ? "Скрыть остальные" : "Остальные треды"} · {tree.history.length}
                </button>
              )}
              {tree.history.length > 0 && (
                <AnimatedHeight collapsed={!all}>
                  {all && <div className="dp-list">{tree.history.map(render)}</div>}
                </AnimatedHeight>
              )}
            </>
          )}
        </AnimatedHeight>
      </section>
    </AiTime.Provider>
  );
}

function Overlay() {
  const id = useSyncExternalStore(subscribe, () => target);
  return (
    <Advisor target={id}>
      <Dialog
        open={id !== null}
        onOpenChange={(visible) => {
          if (!visible) show(null);
        }}
      >
        <DialogContent
          hideCloseButton
          className="dp-window top-[max(24px,7dvh)] max-h-[86dvh] w-full max-w-2xl translate-y-0 gap-0 overflow-y-auto p-0 md:rounded-2xl"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <div className="dp-header">
            <DialogTitle>Deep Progress</DialogTitle>
            <DialogClose aria-label="Закрыть">
              <Icon name="X" className="size-4" />
            </DialogClose>
          </div>
          <DialogDescription className="sr-only">
            События последнего хода треда и его дочерних веток
          </DialogDescription>
          {id && <Progress key={id} threadId={id} />}
        </DialogContent>
      </Dialog>
    </Advisor>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadAction({
    id: "progress",
    title: "Deep Progress",
    icon: "ListTodo",
    order: 38,
    group: groups.open,
    item: ({ thread }) => ({ label: "Deep Progress", icon: "ListTodo", run: () => show(thread.id) }),
  });
  app.slots.experimental_appOverlay({ id: "progress", component: Overlay });
});
