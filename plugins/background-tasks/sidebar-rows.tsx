// Rows for a thread's running background tasks, drawn in bb's sidebar right under the thread's own row.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { experimental_useSidebarThreads, useBbNavigate, useRpc, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { AnimatedHeight, DURATION_MS, EASE, useNow } from "./motion";
import { toggleFold, useFolded } from "./fold";
import { placeFold } from "./fold-button";
import { requestOpen } from "./open-request";
import type { rpcContract } from "./server";
import type { RunningTask } from "./shared";
import { placeAfter, useAnchors, type Anchor } from "./sidebar-dom";
import { formatElapsed } from "./text";
import { useStrings } from "./use-strings";

const REFRESH_MS = 30_000;
const CHUNK = 40;
export const FADE_MS = 180;
/** A tree level in bb's list: rows indent by this much per depth. */
const LEVEL_PX = 24;

const CSS = `
[data-background-tasks] { position: relative; }
.bbt-rows { position: relative; display: flex; flex-direction: column; gap: 1px; padding-top: 1px; }
.bbt-line { position: absolute; top: 0; bottom: 0; left: var(--bbt-line); width: 1px; background: var(--border-hairline, var(--border)); opacity: .7; pointer-events: none; }
.bbt-row {
  display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; height: 26px;
  padding: 0 8px 0 var(--bbt-indent); border: 0; border-radius: 6px; background: transparent;
  color: var(--muted-foreground); font: inherit; font-size: 13px; line-height: 1; text-align: left; cursor: pointer;
  transition: background-color 150ms ${EASE}, color 150ms ${EASE}, opacity ${FADE_MS}ms ${EASE}, transform ${DURATION_MS}ms ${EASE};
}
.bbt-row:hover { background: var(--sidebar-accent); color: var(--sidebar-accent-foreground, var(--foreground)); }
.bbt-row:focus-visible { outline: none; box-shadow: inset 0 0 0 2px var(--sidebar-ring, var(--ring)); }
.bbt-row[data-state="entering"] { opacity: 0; transform: translateY(-3px); }
.bbt-row[data-state="leaving"] { opacity: 0; pointer-events: none; }
.bbt-icon { display: inline-flex; flex-shrink: 0; align-items: center; justify-content: center; width: 16px; height: 16px; color: var(--subtle-foreground, var(--muted-foreground)); }
.bbt-icon svg, .bbt-icon [data-icon-root] { width: 14px; height: 14px; }
.bbt-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 1.3; }
.bbt-time { flex-shrink: 0; font-size: 11px; font-variant-numeric: tabular-nums; color: var(--subtle-foreground, var(--muted-foreground)); }
[data-bbt-title]:has(.bb-thread-title) { flex: 0 1 auto !important; }
[data-bbt-title]:not(:has(.bb-thread-title)) ~ [data-bbt-fold] { display: none; }
[data-bbt-fold] {
  z-index: 10; display: inline-flex; flex-shrink: 0; align-items: center; justify-content: center; width: 20px; height: 20px;
  margin: -2px 0; padding: 0; border: 0; border-radius: 6px; background: transparent; color: inherit; cursor: pointer; pointer-events: auto;
}
[data-bbt-fold]:not(.bb-sidebar-hover-actions) { position: relative; }
[data-bbt-fold]:hover { background: var(--state-hover, var(--sidebar-accent)); }
[data-bbt-fold]:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--sidebar-ring, var(--ring)); }
[data-bbt-fold] svg { width: 12px; height: 12px; transition: transform 150ms ${EASE}; }
[data-bbt-fold][aria-expanded="true"] svg { transform: rotate(90deg); }
@media (prefers-reduced-motion: reduce) { [data-bbt-fold] svg { transition: none; } }
@media (pointer: coarse) { .bbt-row { height: 36px; font-size: 14px; } }
@media (prefers-reduced-motion: reduce) { .bbt-row { transition: none; transform: none !important; } }
`;

const ICON = { command: "Terminal", agent: "Bot" } as const;

/** Item ids already drawn once: a row that comes back after scrolling does not animate in again. */
const seen = new Set<string>();
/** Only a task that has just started animates in; one found running when the sidebar loads simply appears. */
const NEW_TASK_MS = 15_000;
const isNew = (task: RunningTask) => !seen.has(task.itemId) && task.startedAt !== null && Date.now() - task.startedAt < NEW_TASK_MS;

const hasWork = (thread: PluginSidebarThread) =>
  !thread.isHidden && !thread.isArchived && thread.activity.backgroundCommands + thread.activity.backgroundAgents > 0;

/** Running tasks of the threads bb reports background work for; a thread is read again when its counts change. */
function useRunningTasks(threads: readonly PluginSidebarThread[]): Record<string, RunningTask[]> {
  const rpc = useRpc<typeof rpcContract>();
  const [tasks, setTasks] = useState<Record<string, RunningTask[]>>({});
  const signature = threads
    .filter(hasWork)
    .map((thread) => `${thread.id}:${thread.activity.backgroundCommands}:${thread.activity.backgroundAgents}:${thread.status}`)
    .sort()
    .join("|");
  const known = useRef(new Map<string, string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** Reads these threads in chunks; each chunk lands as it arrives, and a failed one keeps what it had. */
  const read = useCallback(
    async (wanted: readonly string[]) => {
      for (let index = 0; index < wanted.length; index += CHUNK) {
        const chunk = wanted.slice(index, index + CHUNK);
        try {
          const { threads: page } = await rpc.call("tasks", { threadIds: chunk });
          if (!mounted.current) return;
          setTasks((now) => {
            const next = { ...now };
            // A thread that lost its work meanwhile is not brought back.
            for (const id of chunk) if (known.current.has(id)) next[id] = page[id] ?? now[id] ?? [];
            return next;
          });
        } catch {
          // The next count change or refresh reads it again.
        }
      }
    },
    [rpc],
  );
  useEffect(() => {
    const next = new Map(
      (signature === "" ? [] : signature.split("|")).map((part) => [part.slice(0, part.indexOf(":")), part] as const),
    );
    const changed = [...next].filter(([id, part]) => known.current.get(id) !== part).map(([id]) => id);
    known.current = next;
    setTasks((now) => {
      const kept = Object.fromEntries(Object.entries(now).filter(([id]) => next.has(id)));
      return Object.keys(kept).length === Object.keys(now).length ? now : kept;
    });
    if (changed.length > 0 && !document.hidden) void read(changed);
  }, [signature, read]);
  const busy = signature !== "";
  useEffect(() => {
    if (!busy) return;
    const all = () => {
      if (!document.hidden) void read([...known.current.keys()]);
    };
    const timer = setInterval(all, REFRESH_MS);
    document.addEventListener("visibilitychange", all);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", all);
    };
  }, [busy, read]);
  return tasks;
}

/** Threads with tasks now, plus those that just lost their last one, so the rows can leave smoothly. */
export function useTracked(tasks: Record<string, RunningTask[]>): ReadonlySet<string> {
  const current = useMemo(() => new Set(Object.keys(tasks).filter((id) => tasks[id]!.length > 0)), [tasks]);
  const [previous, setPrevious] = useState<ReadonlySet<string>>(current);
  const [lingering, setLingering] = useState<ReadonlySet<string>>(new Set());
  if (previous !== current) {
    // Adjusted while rendering: a thread that just lost its last task must not drop out for even one render,
    // or its rows unmount at once instead of fading.
    setPrevious(current);
    const next = new Set([...lingering].filter((id) => !current.has(id)));
    for (const id of previous) if (!current.has(id)) next.add(id);
    if (next.size !== lingering.size || [...next].some((id) => !lingering.has(id))) setLingering(next);
  }
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    for (const [id, timer] of timers.current) {
      if (lingering.has(id)) continue;
      clearTimeout(timer);
      timers.current.delete(id);
    }
    for (const id of lingering) {
      if (timers.current.has(id)) continue;
      const timer = setTimeout(() => {
        timers.current.delete(id);
        setLingering((now) => new Set([...now].filter((each) => each !== id)));
      }, FADE_MS + DURATION_MS + 100);
      timers.current.set(id, timer);
    }
  }, [lingering]);
  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((timer) => clearTimeout(timer));
  }, []);
  return useMemo(() => new Set([...current, ...lingering]), [current, lingering]);
}

interface Shown {
  task: RunningTask;
  state: "entering" | "shown" | "leaving";
}

/** The tasks to draw: new ones fade in, ended ones fade out before they go. */
function useShown(tasks: readonly RunningTask[]): Shown[] {
  const [shown, setShown] = useState<Shown[]>(() =>
    tasks.map((task) => ({ task, state: isNew(task) ? "entering" : "shown" })),
  );
  useEffect(() => {
    setShown((now) => {
      const ids = new Set(tasks.map((task) => task.itemId));
      const known = new Set(now.map((each) => each.task.itemId));
      const updated = now.map((each): Shown => {
        if (!ids.has(each.task.itemId)) return each.state === "leaving" ? each : { ...each, state: "leaving" };
        return { task: tasks.find((task) => task.itemId === each.task.itemId)!, state: each.state === "leaving" ? "shown" : each.state };
      });
      const added = tasks
        .filter((task) => !known.has(task.itemId))
        .map((task): Shown => ({ task, state: isNew(task) ? "entering" : "shown" }));
      return [...updated, ...added];
    });
  }, [tasks]);
  if (seen.size > 5000) seen.clear();
  for (const each of shown) if (each.state !== "entering") seen.add(each.task.itemId);
  const entering = shown.some((each) => each.state === "entering");
  const leaving = shown.some((each) => each.state === "leaving");
  useEffect(() => {
    if (!entering) return;
    // Let the row paint in its "from" state first, then transition in.
    const frame = requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        setShown((now) =>
          now.map((each) => {
            if (each.state !== "entering") return each;
            return { ...each, state: "shown" };
          }),
        ),
      ),
    );
    return () => cancelAnimationFrame(frame);
  }, [entering]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setShown((now) => now.filter((each) => each.state !== "leaving")), FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  return shown;
}

function TaskRow({ shown, threadId }: { shown: Shown; threadId: string }) {
  const navigate = useBbNavigate();
  const now = useNow();
  const { task } = shown;
  const t = useStrings();
  const elapsed = task.startedAt === null ? null : formatElapsed(now - task.startedAt, t);
  const open = (event: MouseEvent<HTMLButtonElement>) => {
    const split = event.metaKey || event.ctrlKey;
    requestOpen({ threadId, itemId: task.itemId, title: task.description, split });
    navigate.toThread(threadId, split ? { split: true } : undefined);
  };
  return (
    <button
      type="button"
      className="bbt-row"
      data-kind={task.kind}
      data-state={shown.state === "shown" ? undefined : shown.state}
      title={task.description}
      aria-label={`${task.description}, ${t.kinds[task.kind]}`}
      tabIndex={shown.state === "leaving" ? -1 : undefined}
      onClick={open}
    >
      <span className="bbt-icon" aria-hidden="true">
        <Icon name={ICON[task.kind]} />
      </span>
      <span className="bbt-text">{task.description}</span>
      {elapsed === null ? null : <span className="bbt-time">{elapsed}</span>}
    </button>
  );
}

function TaskRows({ anchor, tasks }: { anchor: Anchor; tasks: readonly RunningTask[] }) {
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.setAttribute("data-background-tasks", anchor.threadId);
    element.setAttribute("role", "group");
    // The list spaces its children with margins; a folded group must not add one.
    element.style.margin = "0";
    return element;
  });
  const t = useStrings();
  useLayoutEffect(() => host.setAttribute("aria-label", t.rows), [host, t]);
  useLayoutEffect(() => placeAfter(host, anchor.row), [host, anchor.row]);
  const shown = useShown(tasks);
  const folded = useFolded(anchor.threadId);
  const collapsed = anchor.chevron ? anchor.collapsed : folded;
  const fold = useRef<ReturnType<typeof placeFold>>(null);
  useLayoutEffect(() => {
    if (anchor.chevron) return;
    const placed = placeFold(anchor.row, () => toggleFold(anchor.threadId));
    fold.current = placed;
    return () => {
      placed?.remove();
      fold.current = null;
    };
  }, [anchor.row, anchor.threadId, anchor.chevron]);
  useLayoutEffect(() => fold.current?.update(folded, t), [folded, t, anchor.row, anchor.chevron]);
  const [fresh] = useState(() => tasks.length > 0 && tasks.every(isNew));
  const style = { "--bbt-indent": `${anchor.padding + LEVEL_PX}px`, "--bbt-line": `${anchor.padding + 8}px` } as CSSProperties;
  return createPortal(
    <AnimatedHeight collapsed={collapsed || shown.every((each) => each.state === "leaving")} fromZero={fresh}>
      <div className="bbt-rows" style={style}>
        <span className="bbt-line" aria-hidden="true" />
        {shown.map((each) => (
          <TaskRow key={each.task.itemId} shown={each} threadId={anchor.threadId} />
        ))}
      </div>
    </AnimatedHeight>,
    host,
  );
}

const EMPTY: readonly RunningTask[] = [];

export function SidebarTasks() {
  const { threads } = experimental_useSidebarThreads();
  const tasks = useRunningTasks(threads);
  const tracked = useTracked(tasks);
  const anchors = useAnchors(tracked);
  if (anchors.length === 0) return null;
  return (
    <>
      <style>{CSS}</style>
      {anchors.map((anchor) => (
        // Keyed by bb's row element: a row bb mounts again gets fresh rows of its own.
        <TaskRows key={keyOf(anchor.row)} anchor={anchor} tasks={tasks[anchor.threadId] ?? EMPTY} />
      ))}
    </>
  );
}

const keys = new WeakMap<HTMLElement, string>();
let nextKey = 0;
function keyOf(row: HTMLElement): string {
  let key = keys.get(row);
  if (key === undefined) {
    key = `row-${nextKey++}`;
    keys.set(row, key);
  }
  return key;
}
