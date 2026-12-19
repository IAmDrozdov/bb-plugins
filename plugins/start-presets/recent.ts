// Which threads the Recent list shows and what it says about their age.
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { stateOf, type ActivityThread } from "./activity.ts";

export const RECENT_MS = 24 * 60 * 60_000;

export type RecentThread = ActivityThread & Pick<PluginSidebarThread, "archivedAt" | "latestAttentionAt" | "experimental_statusChangedAt">;

/** When the thread last worked. Not `updatedAt`: reading, renaming and archiving move that one. */
export function lastWorked(thread: RecentThread, now: number): number {
  return stateOf(thread) === "working" ? now : Math.max(thread.latestAttentionAt, thread.experimental_statusChangedAt);
}

/** Threads that worked in the last day, archived or not, latest first. */
export function recentThreads<T extends RecentThread>(threads: readonly T[], now: number): { thread: T; at: number }[] {
  return threads
    .filter((thread) => !thread.isHidden)
    .map((thread) => ({ thread, at: lastWorked(thread, now) }))
    .filter(({ at }) => now - at < RECENT_MS)
    .sort((a, b) => b.at - a.at || b.thread.latestAttentionAt - a.thread.latestAttentionAt);
}

/** bb lists archived threads latest archived first, so one archived before the window ends the search. */
export function needsOlderArchived(threads: readonly RecentThread[], now: number): boolean {
  return threads.every(({ archivedAt }) => archivedAt === null || now - archivedAt < RECENT_MS);
}

/** "now", "42m" or "3h". */
export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "now";
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`;
}
