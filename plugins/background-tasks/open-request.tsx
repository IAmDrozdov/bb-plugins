// Opening a task's tab: the sidebar is outside any thread, so it leaves a request that an invisible row
// under the thread's header picks up with that thread's own panel. The same row links the task names
// in bb's "Running background …" card above that thread's composer.
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import {
  experimental_useAppPanel,
  experimental_useSidebarThreads,
  useRpc,
  type ExperimentalThreadHeaderRowProps,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract } from "./server";
import type { Language } from "./strings";
import { LINK_ATTR, LINK_CSS, linkOf, linkTaskNames, paneOf, touchesCard, unlinkAll, type LinkTarget } from "./strip-links";
import { useStrings } from "./use-strings";

/** bb fixes a tab's title when it is registered, so the task tab is registered once for each language. */
export const taskTab = (language: Language) => ({ id: language === "en" ? "task" : `task-${language}`, context: { kind: "thread" }, availability: "action" }) as const;

export interface OpenRequest {
  threadId: string;
  itemId: string;
  title: string;
  /** Asked for a new split: the pane that mounts for it takes the request, not one already showing the thread. */
  split: boolean;
  at: number;
}

/** A request the thread does not pick up within this time is dropped, so a tab never opens much later. */
const REQUEST_TTL_MS = 15_000;
/** How long a pane already showing the thread leaves a split request to the new pane before taking it itself. */
const SPLIT_GRACE_MS = 1_000;

let pending: OpenRequest | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export function requestOpen(request: Omit<OpenRequest, "at">) {
  pending = { ...request, at: Date.now() };
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function takeRequest(threadId: string, now = Date.now()): OpenRequest | null {
  if (pending === null || pending.threadId !== threadId) return null;
  const request = pending;
  pending = null;
  emit();
  return now - request.at <= REQUEST_TTL_MS ? request : null;
}

/** How long a declined tab is tried again: the panel of a thread that has just opened accepts none for a few frames. */
export const PANEL_READY_MS = 1_000;
const RETRY_MS = 50;

/** Tries until the panel accepts the tab, then gives up with `onDeclined`. Returns what stops it. */
export function openWhenReady(tryOpen: () => boolean, onDeclined: () => void): () => void {
  const until = Date.now() + PANEL_READY_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attempt = () => {
    if (tryOpen()) return;
    if (Date.now() >= until) onDeclined();
    else timer = setTimeout(attempt, RETRY_MS);
  };
  attempt();
  return () => clearTimeout(timer);
}

export const tabTitle = (description: string) => (description.length > 40 ? description.slice(0, 39) + "…" : description);

/** Renders nothing visible; opens task tabs in this thread's side panel. */
export function TaskTabOpener({ threadId }: ExperimentalThreadHeaderRowProps) {
  const panel = experimental_useAppPanel();
  const t = useStrings();
  const marker = useRef<HTMLSpanElement>(null);
  const [mountedAt] = useState(() => Date.now());
  const current = useSyncExternalStore(subscribe, () => pending, () => null);
  const stop = useRef<() => void>(() => undefined);
  useEffect(() => () => stop.current(), []);
  const open = (itemId: string, title: string) => {
    stop.current();
    stop.current = openWhenReady(
      () => panel.openTab({ tab: taskTab(t.language), params: { threadId, itemId }, title: tabTitle(title) }),
      () => toast.error(t.tabNotOpened),
    );
  };
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });
  useEffect(() => {
    if (current?.threadId !== threadId) return;
    const take = () => {
      const request = takeRequest(threadId);
      if (request !== null) openRef.current(request.itemId, request.title);
    };
    // Splits can be off or at their cap; then no new pane mounts and this one opens it after all.
    if (!current.split || mountedAt > current.at) return take();
    const timer = setTimeout(take, SPLIT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [current, threadId, mountedAt]);
  useStripLinks(threadId, marker, openRef);
  return (
    <span ref={marker} hidden>
      <style>{LINK_CSS}</style>
    </span>
  );
}

/** Running tasks of one thread, read again whenever bb's counts of its background work change. */
function useThreadTasks(threadId: string): LinkTarget[] {
  const rpc = useRpc<typeof rpcContract>();
  const { threads } = experimental_useSidebarThreads();
  const thread = threads.find((each) => each.id === threadId);
  // A thread missing from the sidebar (hidden) is read once.
  const signature = thread === undefined ? "?" : `${thread.activity.backgroundCommands}:${thread.activity.backgroundAgents}`;
  const [tasks, setTasks] = useState<LinkTarget[]>([]);
  useEffect(() => {
    if (signature === "0:0") {
      setTasks((now) => (now.length === 0 ? now : []));
      return;
    }
    let live = true;
    rpc
      .call("tasks", { threadIds: [threadId] })
      .then(({ threads: read }) => live && setTasks(read[threadId] ?? []))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [rpc, threadId, signature]);
  return tasks;
}

/** Links the task names in the card above this pane's composer while the thread has running tasks. */
function useStripLinks(threadId: string, marker: RefObject<HTMLSpanElement | null>, open: RefObject<(itemId: string, title: string) => void>) {
  const tasks = useThreadTasks(threadId);
  useEffect(() => {
    const pane = marker.current === null ? null : paneOf(marker.current);
    if (pane === null || tasks.length === 0) return;
    let frame = 0;
    const apply = () => {
      frame = 0;
      linkTaskNames(pane, tasks);
    };
    apply();
    // Only changes in or around the card matter; text-only updates (its live timer) are not observed at all.
    const observer = new MutationObserver((records) => {
      if (frame === 0 && records.some(touchesCard)) frame = requestAnimationFrame(apply);
    });
    observer.observe(pane, { childList: true, subtree: true });
    const activate = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== "Enter") return;
      const link = linkOf(pane, event.target);
      if (link === null) return;
      event.preventDefault();
      open.current(link.getAttribute(LINK_ATTR)!, link.title);
    };
    pane.addEventListener("click", activate);
    pane.addEventListener("keydown", activate);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      pane.removeEventListener("click", activate);
      pane.removeEventListener("keydown", activate);
      unlinkAll(pane);
    };
  }, [tasks, marker, open]);
}
