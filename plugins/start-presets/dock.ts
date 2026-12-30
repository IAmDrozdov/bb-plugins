// The number on the bb icon in the Dock: which threads it counts, and how it stays there.
import { stateOf, type ActivityThread } from "./activity.ts";

export const DOCK_LABELS = {
  all: "Ждут ответа и непрочитанные",
  waiting: "Только ждут ответа",
  unread: "Только непрочитанные",
  off: "Не показывать",
};
export type DockMode = keyof typeof DOCK_LABELS;

export const isDockMode = (value: unknown): value is DockMode => typeof value === "string" && Object.hasOwn(DOCK_LABELS, value);

/** What the bb app takes from its page: it writes the number of pending threads on the icon, and a mere dot for unread ones. */
export interface DockReport {
  pendingThreadIds: string[];
  unreadThreadIds: string[];
}

/** Every counted thread goes in as a pending one. A thread that still works is not counted, unless it waits for the user. */
export function dockReport(threads: readonly ActivityThread[], mode: DockMode): DockReport {
  const counted = threads.filter((thread) => {
    const state = stateOf(thread);
    if (state === null || state === "working") return false;
    const waits = state === "waiting" && (mode === "all" || mode === "waiting");
    return waits || (thread.isUnread && (mode === "all" || mode === "unread"));
  });
  return { pendingThreadIds: counted.map((thread) => thread.id), unreadThreadIds: [] };
}

const AGAIN_MS = [500, 3000];

/**
 * The last report wins, and bb's own page sends one after each change of the list. So this one goes after the effects
 * of the same render, and again later in case bb read its list more slowly. No frames and no state: the window can be hidden.
 */
export function reportLast(send: () => void): () => void {
  let live = true;
  queueMicrotask(() => {
    if (live) send();
  });
  const timers = AGAIN_MS.map((ms) => setTimeout(send, ms));
  return () => {
    live = false;
    timers.forEach(clearTimeout);
  };
}
