// The states the sidebar dots show, counted for one row and for a group header.
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

export type ActivityThread = Pick<
  PluginSidebarThread,
  "id" | "parentThreadId" | "projectId" | "status" | "runtimeStatus" | "indicator" | "activity" | "hasPendingInteraction" | "isUnread" | "isPinned" | "isHidden" | "isArchived"
> & {
  /** The user marked the thread as finished locally: only the push and the review are left. */
  isReady?: boolean;
};
export interface Activity {
  working: number;
  waiting: number;
  done: number;
  failed: number;
  ready: number;
}
export type ThreadState = keyof Activity;

const BUSY = new Set(["starting", "active", "stopping", "provisioning", "waiting-for-host"]);
const BUSY_INDICATORS = new Set(["runtime", "workflow", "background-agent", "background-command", "plan-mode", "working-draft"]);

export function stateOf(thread: ActivityThread): ThreadState | null {
  if (thread.isHidden || thread.isArchived) return null;
  if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") return "waiting";
  if (thread.status === "error" || thread.indicator === "unread-error" || thread.indicator === "queued-failed") return "failed";
  if (BUSY.has(thread.status) || BUSY.has(thread.runtimeStatus) || BUSY_INDICATORS.has(thread.indicator) || hasBackgroundWork(thread)) return "working";
  // The user's own mark is the resting state: it outlasts reading the thread and gives way only to live work.
  if (thread.isReady) return "ready";
  return thread.isUnread ? "done" : null;
}

// bb's `indicator` puts "unread-success" over background agents and commands, so read their counts.
function hasBackgroundWork({ activity }: ActivityThread): boolean {
  return activity.backgroundAgents + activity.backgroundCommands > 0;
}

export const none = (): Activity => ({ working: 0, waiting: 0, done: 0, failed: 0, ready: 0 });

/** A thread whose last reply holds an unanswered form waits for the user like one with a pending interaction. */
export function markAsking<T extends ActivityThread>(threads: readonly T[], asking: ReadonlySet<string>): T[] {
  return threads.map((thread) => (asking.has(thread.id) ? { ...thread, hasPendingInteraction: true } : thread));
}

/** Carries the user's "ready to push" marks into the threads. */
export function markReady<T extends ActivityThread>(threads: readonly T[], ready: ReadonlySet<string>): T[] {
  return ready.size === 0 ? [...threads] : threads.map((thread) => (ready.has(thread.id) ? { ...thread, isReady: true } : thread));
}

/** The thread, then its parents, nearest first. */
function* lineage(thread: ActivityThread, byId: ReadonlyMap<string, ActivityThread>): Generator<ActivityThread> {
  const seen = new Set<string>();
  for (let at: ActivityThread | undefined = thread; at !== undefined && !seen.has(at.id); at = byId.get(at.parentThreadId ?? "")) {
    seen.add(at.id);
    yield at;
  }
}

const indexById = (threads: readonly ActivityThread[]) => new Map(threads.map((thread) => [thread.id, thread]));

/** The top row a thread is listed in, itself or a parent, and the key of the group that row is in. */
function placeOf(thread: ActivityThread, byId: ReadonlyMap<string, ActivityThread>, personalProjectIds: ReadonlySet<string>): { row: ActivityThread; key: string } {
  // bb lists a child thread under its parent, whatever project the child is in; a pinned one is a row of its own.
  let row = thread;
  for (const each of lineage(thread, byId)) {
    if (!each.isHidden && !each.isArchived) row = each;
    if (each.isPinned) break;
  }
  return { row, key: row.isPinned ? "pinned" : personalProjectIds.has(row.projectId) ? "threads" : `project:${row.projectId}` };
}

/** Threads per sidebar group without the child threads: the number next to the group's name. */
export function countThreads(threads: readonly ActivityThread[], personalProjectIds: ReadonlySet<string>): Map<string, number> {
  const byId = indexById(threads);
  const groups = new Map<string, number>();
  for (const thread of threads) {
    if (thread.isHidden || thread.isArchived) continue;
    const { row, key } = placeOf(thread, byId, personalProjectIds);
    if (row === thread) groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return groups;
}

/**
 * Counts by the sidebar group a thread is listed under: `pinned`, `project:<id>`, or `threads` for no project.
 * Child threads count too, so a header always equals the sum of the dots on the rows under it.
 */
export function countActivity<T extends ActivityThread>(threads: readonly T[], personalProjectIds: ReadonlySet<string>, members?: Map<string, T[]>): Map<string, Activity> {
  const byId = indexById(threads);
  const groups = new Map<string, Activity>();
  for (const thread of threads) {
    const state = stateOf(thread);
    if (state === null) continue;
    const { key } = placeOf(thread, byId, personalProjectIds);
    add(groups, key, state);
    if (members) {
      const group = members.get(key) ?? [];
      group.push(thread);
      members.set(key, group);
    }
  }
  return groups;
}

function add(counts: Map<string, Activity>, key: string, state: ThreadState): void {
  const activity = counts.get(key) ?? none();
  activity[state] += 1;
  counts.set(key, activity);
}

/** Counts per listed row: the thread itself and the child threads folded away under it. */
export function rowActivity(threads: readonly ActivityThread[], isListed: (threadId: string) => boolean): Map<string, Activity> {
  const byId = indexById(threads);
  const rows = new Map<string, Activity>();
  for (const thread of threads) {
    const state = stateOf(thread);
    if (state === null) continue;
    for (const { id, isPinned } of lineage(thread, byId)) {
      if (isListed(id)) {
        add(rows, id, state);
        break;
      }
      // A pinned thread is listed under Pinned, not under its parent.
      if (isPinned) break;
    }
  }
  return rows;
}

export function sumActivity(items: Iterable<Activity | undefined>): Activity {
  const total = none();
  for (const item of items)
    if (item !== undefined) for (const key of Object.keys(total) as ThreadState[]) total[key] += item[key];
  return total;
}
