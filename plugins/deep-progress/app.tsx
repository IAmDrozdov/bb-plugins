import { memo, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS as groups,
  useBbNavigate,
  useRpc,
  useSettings,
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
import { stringsFor } from "./strings";
import { actionText, backgroundTasks, brief, progressIcon, reasonText, span, stateIcon, when, type Open } from "./view";
import { useWords, Words } from "./words";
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
  const t = useWords();
  const plan = row.plan;
  const action = actionText(row, t);
  return (
    <div className="dp-details">
      {parent && <div>{t.parent(parent)}</div>}
      {row.start && (
        <div>
          {t.turn(when(row.start, t), row.end ? when(row.end, t) : "")}
          {row.turnBy === "notice" && t.byNotice}
        </div>
      )}
      {action && row.actionAt && (
        <div>
          <time>{when(row.actionAt, t)}</time>
          {row.reason === "running" ? t.reasons.running : t.lastTool} · {action}
        </div>
      )}
      {row.message && row.messageAt && (
        <button
          className="dp-said"
          disabled={row.messageSeq === null}
          title={row.messageSeq === null ? t.stillWriting : t.openMessage}
          onClick={() => row.messageSeq !== null && open(row.id, row.messageSeq)}
        >
          <span>
            <time>{when(row.messageAt, t)}</time>
            {t.agentSaid(row.message)}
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
          <span>{t.agentAsks(row.questions.join(" · "))}</span>
          {row.questionsSeq !== null && <Icon name="ArrowUpRight" className="size-3.5" />}
        </button>
      )}
      {backgroundTasks(row, t).map((task, i) => (
        <div key={i}>{t.inBackground(task)}</div>
      ))}
      {plan.length > 0 && (
        <>
          <div>
            {row.planOld && row.planAt ? t.agentPlanOf(when(row.planAt, t)) : t.agentPlan}
          </div>
          <ol aria-label={t.latestPlan}>
            {plan.map((step, i) => (
              <li key={i} data-status={step.status}>
                <Icon name={progressIcon[step.status]} className="size-3.5" />
                <span className="sr-only">{t.steps[step.status]}</span>
                {step.text}
              </li>
            ))}
          </ol>
        </>
      )}
      {row.estimate && (
        <div>{t.measured(row.estimate.samples)}</div>
      )}
      {row.partial && <div>{t.partial}</div>}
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
  const t = useWords();
  const label = t.states[row.state];
  const { source, text } = brief(row, grouped, t);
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
            <Icon name={stateIcon[row.state]} className="size-3.5" />
            {label}
          </span>
        </button>
        <button
          className="dp-go"
          aria-label={t.openThread(row.title)}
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
        {row.archived && <span>{t.archived}</span>}
        {row.hidden && <span>{t.hidden}</span>}
        {row.plan.length > 0 && (
          <span className="dp-steps" data-old={row.planOld || undefined}>
            <span className="dp-track">
              <i style={{ width: (100 * done) / row.plan.length + "%" }} />
            </span>
            {t.planDone(done, row.plan.length, row.planOld)}
          </span>
        )}
        {row.stale && <span role="alert">{t.stale}</span>}
        {elapsed && <span>{t.elapsed(elapsed)}</span>}
        {row.estimate && (
          <span className="dp-forecast">
            {t.planEnds(when(row.estimate.at, t), reliability(row.estimate))}
          </span>
        )}
        {row.state !== "unknown" && !grouped && <span>{t.lastEvent(when(row.last, t))}</span>}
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
  const t = useWords();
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
  const summary = data && overview(data, t);
  const render = ({ row, depth }: { row: Entry; depth: number }) => (
    <ThreadRow
      key={row.id}
      row={row}
      depth={depth}
      open={open}
      grouped={!!summary?.commonFailure && !row.archived && row.state === "failed"}
      elapsed={
        data && row.state === "working" && row.start && !row.end && !row.stale
          ? span(data.at - row.start, t)
          : ""
      }
      parent={depth > 1 ? tree?.byId.get(row.parent ?? "")?.title : undefined}
    />
  );
  return (
    <AiTime.Provider value={failed ? null : (data?.at ?? null)}>
      <section className="dp">
        <div className="dp-switch" role="group" aria-label={t.view}>
          <button aria-pressed={!focus} onClick={() => choose(null)}>
            {t.progress}
          </button>
          <button aria-pressed={!!focus} onClick={() => choose(focus ?? threadId)}>
            {t.readiness}
          </button>
        </div>
        <div className="dp-info">
          <div>
            <strong>{summary?.title ?? (failed ? t.unavailable : t.reading)}</strong>
            {summary?.commonFailure && (
              <div>
                {reasonText(summary.commonFailure, t)} · {when(summary.commonFailure.last, t)}
              </div>
            )}
            {summary?.estimate && <div>{t.longest(when(summary.estimate, t))}</div>}
          </div>
          <button
            className="dp-refresh"
            disabled={busy}
            onClick={() => retry((n) => n + 1)}
            aria-label={t.refresh}
          >
            {data && new Date(data.at).toLocaleTimeString(t.locale)}
            <Icon name="ArrowReloadHorizontal" className="size-3.5" />
          </button>
        </div>
        {failed && <div role="alert">{t.notRefreshed}</div>}
        {data && data.missing > 0 && <div role="alert">{t.noAccess(data.missing)}</div>}
        {data && data.pending > 0 && <div role="status">{t.loading(data.pending)}</div>}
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
                {t.branchGone}
              </button>
            ))}
          {!focus && tree && (
            <>
              <div className="dp-list">{tree.main.map(render)}</div>
              {tree.history.length > 0 && (
                <button className="dp-more" onClick={() => expand(!all)} aria-expanded={all}>
                  <Icon name="ChevronDown" className="size-3.5 dp-arrow" />
                  {(all ? t.hideRest : t.showRest)(tree.history.length)}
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
  const t = stringsFor(useSettings().values?.language);
  return (
    <Words.Provider value={t}>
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
              <DialogClose aria-label={t.close}>
                <Icon name="X" className="size-4" />
              </DialogClose>
            </div>
            <DialogDescription className="sr-only">
              {t.about}
            </DialogDescription>
            {id && <Progress key={id} threadId={id} />}
          </DialogContent>
        </Dialog>
      </Advisor>
    </Words.Provider>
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
