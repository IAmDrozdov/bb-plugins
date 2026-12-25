// Which threads' task rows are folded with the plugin's own chevron; kept in this browser.
import { useSyncExternalStore } from "react";

const KEY = "bb.background-tasks.folded";
const LIMIT = 200;
const listeners = new Set<() => void>();

function read(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

let folded = new Set(read());

export function toggleFold(threadId: string) {
  const next = new Set(folded);
  if (!next.delete(threadId)) next.add(threadId);
  folded = next;
  try {
    localStorage.setItem(KEY, JSON.stringify([...next].slice(-LIMIT)));
  } catch {
    // Without storage the fold lasts until the page reloads.
  }
  for (const listener of listeners) listener();
}

function subscribe(update: () => void) {
  listeners.add(update);
  return () => void listeners.delete(update);
}

export function useFolded(threadId: string): boolean {
  return useSyncExternalStore(subscribe, () => folded.has(threadId), () => false);
}
