// Which threads the «Активные чаты» section of the New thread screen shows, and in what order.
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { markAsking, rowActivity, stateOf, type Activity, type ThreadState } from "./activity.ts";
import { lastWorked, RECENT_MS, type RecentThread } from "./recent.ts";

export type ActiveThread = RecentThread & Pick<PluginSidebarThread, "lastReadAt">;
export type RowState = ThreadState | "idle";

/** Most urgent first: what waits for the user, then what broke, what finished, what still works. */
export const URGENCY: readonly RowState[] = ["waiting", "failed", "done", "working", "idle"];
export const SHOWN_AT_FIRST = 6;

export interface ActiveRow<T extends ActiveThread> {
  thread: T;
  /** The thread and the child threads folded into it, by state. */
  counts: Activity;
  state: RowState;
  /** When the row was last read or last worked, children included. */
  at: number;
  /** When the latest of its working threads started; orders the working rows, whose `at` is always now. */
  startedAt: number;
  /** The threads behind `counts`: the row's own thread, then its children, in list order. */
  members: T[];
}

/** The rows to show, most urgent first; a child thread folds into its row like in the sidebar. */
export function activeRows<T extends ActiveThread>(threads: readonly T[], asking: ReadonlySet<string>, now: number): ActiveRow<T>[] {
  const plain = threads.filter((thread) => !thread.isHidden && !thread.isArchived);
  const marked = markAsking(plain, asking);
  const byId = new Map(marked.map((thread) => [thread.id, thread]));
  const isRow = (id: string): boolean => {
    const thread = byId.get(id);
    return thread !== undefined && (thread.isPinned || !byId.has(thread.parentThreadId ?? ""));
  };
  const counts = rowActivity(marked, isRow);
  const rows = new Map<string, ActiveRow<T>>();
  for (const thread of marked)
    if (isRow(thread.id)) rows.set(thread.id, { thread, counts: counts.get(thread.id) ?? none(), state: "idle", at: 0, startedAt: 0, members: [] });
  marked.forEach((thread, index) => {
    const row = rows.get(rowOf(thread, byId, isRow) ?? "");
    if (row === undefined) return;
    // The age reads the thread as bb gives it: a form to answer does not stop its background work.
    row.at = Math.max(row.at, thread.lastReadAt ?? 0, lastWorked(plain[index] ?? thread, now));
    const state = stateOf(thread);
    if (state === null) return;
    if (state === "working") row.startedAt = Math.max(row.startedAt, thread.experimental_statusChangedAt);
    if (thread.id === row.thread.id) row.members.unshift(thread);
    else row.members.push(thread);
  });
  return [...rows.values()]
    .map((row) => ({ ...row, state: URGENCY.find((state) => state !== "idle" && row.counts[state] > 0) ?? "idle" }))
    .filter((row) => row.state !== "idle" || now - row.at < RECENT_MS)
    .sort(
      (a, b) =>
        URGENCY.indexOf(a.state) - URGENCY.indexOf(b.state) ||
        (a.state === "working" ? b.startedAt - a.startedAt : 0) ||
        b.at - a.at ||
        (a.thread.id < b.thread.id ? -1 : 1),
    );
}

const none = (): Activity => ({ working: 0, waiting: 0, done: 0, failed: 0 });

/** The id of the row a thread shows in: itself, or the nearest parent that is a row. */
function rowOf(thread: ActiveThread, byId: ReadonlyMap<string, ActiveThread>, isRow: (id: string) => boolean): string | null {
  const seen = new Set<string>();
  for (let at: ActiveThread | undefined = thread; at !== undefined && !seen.has(at.id); at = byId.get(at.parentThreadId ?? "")) {
    if (isRow(at.id)) return at.id;
    seen.add(at.id);
  }
  return null;
}

/** True when a click on the row cannot reach every thread behind its dots. */
export function hasFolded(row: ActiveRow<ActiveThread>): boolean {
  return row.members.some((thread) => thread.id !== row.thread.id);
}
