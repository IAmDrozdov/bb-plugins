// Finds thread rows in bb's own sidebar list and keeps this plugin's nodes placed right after them.
// The markup is bb's and undocumented beyond `data-sidebar-thread-id`; see README.md.
import { useEffect, useState } from "react";

/** A thread's row in bb's list: the box that carries its indent, and whether its children are folded away. */
export interface Anchor {
  threadId: string;
  row: HTMLElement;
  /** The row's left padding, which grows by one step per tree level. */
  padding: number;
  collapsed: boolean;
  /** bb draws a chevron of its own, which it does only for a thread with child threads. */
  chevron: boolean;
}

const LIST = '[data-bb-plugin="thread-list"]';
const LINK = "a[data-sidebar-thread-id]";
const ROW = "[data-sidebar-rename-row]";
/** The fold chevron: an expand toggle that is not a menu trigger. */
const CHEVRON = "button[aria-expanded]:not([aria-haspopup]):not([data-bbt-fold])";

function paddingOf(row: HTMLElement): number {
  const inline = Number.parseFloat(row.style.paddingLeft);
  if (Number.isFinite(inline)) return inline;
  const computed = Number.parseFloat(getComputedStyle(row).paddingLeft);
  return Number.isFinite(computed) ? computed : 8;
}

/** Rows of these threads that bb's list draws now, in document order. */
export function findAnchors(threadIds: ReadonlySet<string>, root: ParentNode = document): Anchor[] {
  if (threadIds.size === 0) return [];
  const anchors: Anchor[] = [];
  for (const link of Array.from(root.querySelectorAll<HTMLElement>(LINK))) {
    const threadId = link.dataset.sidebarThreadId;
    if (threadId === undefined || !threadIds.has(threadId)) continue;
    const row = link.closest<HTMLElement>(ROW);
    if (row === null || row.closest(LIST) === null) continue;
    const chevron = row.querySelector<HTMLElement>(CHEVRON);
    anchors.push({ threadId, row, padding: paddingOf(row), collapsed: chevron?.getAttribute("aria-expanded") === "false", chevron: chevron !== null });
  }
  return anchors;
}

export function sameAnchors(a: readonly Anchor[], b: readonly Anchor[]): boolean {
  return (
    a.length === b.length &&
    a.every((anchor, index) => {
      const other = b[index]!;
      return anchor.row === other.row && anchor.threadId === other.threadId && anchor.padding === other.padding && anchor.collapsed === other.collapsed && anchor.chevron === other.chevron;
    })
  );
}

/** This plugin's nodes in the list, each with the row it follows. */
const placed = new Map<HTMLElement, HTMLElement>();

/** Puts `node` right after `row`, and keeps it there until the returned function runs. */
export function placeAfter(node: HTMLElement, row: HTMLElement): () => void {
  placed.set(node, row);
  reposition(node, row);
  return () => {
    placed.delete(node);
    node.remove();
  };
}

function reposition(node: HTMLElement, row: HTMLElement) {
  if (!row.isConnected) node.remove();
  else if (row.nextElementSibling !== node) row.after(node);
}

/** Drops nodes whose row bb removed and moves back nodes bb's re-render pushed aside. Runs before paint. */
export function repositionAll() {
  for (const [node, row] of placed) reposition(node, row);
}

const WATCHED = `${LINK}, ${ROW}, ${CHEVRON}, [data-sidebar-windowed-item]`;

const inList = (node: Node) => node instanceof Element && node.closest(LIST) !== null;
const holdsList = (node: Node) => node instanceof HTMLElement && (node.matches(LIST) || node.querySelector(LIST) !== null);

function touchesRows(node: Node): boolean {
  return node instanceof HTMLElement && (node.matches(WATCHED) || node.querySelector(WATCHED) !== null);
}

/** The rows of these threads, followed live; no observer runs while the set is empty. */
export function useAnchors(threadIds: ReadonlySet<string>): Anchor[] {
  const [anchors, setAnchors] = useState<Anchor[]>([]);
  const key = [...threadIds].sort().join("\n");
  useEffect(() => {
    const ids = new Set(key === "" ? [] : key.split("\n"));
    const scan = () => setAnchors((now) => {
      const next = findAnchors(ids);
      return sameAnchors(now, next) ? now : next;
    });
    scan();
    if (ids.size === 0) return;
    let frame = 0;
    const observer = new MutationObserver((changes) => {
      let relevant = false;
      for (const change of changes) {
        const nodes = [...Array.from(change.addedNodes), ...Array.from(change.removedNodes)];
        if (change.type === "attributes") relevant ||= change.target instanceof HTMLElement && change.target.matches(CHEVRON) && inList(change.target);
        // Changes inside the list are checked for rows; elsewhere only a list that comes or goes counts.
        else if (inList(change.target)) relevant ||= nodes.some(touchesRows);
        else relevant ||= nodes.some(holdsList);
        if (relevant) break;
      }
      if (!relevant) return;
      repositionAll();
      if (frame === 0) frame = requestAnimationFrame(() => {
        frame = 0;
        scan();
      });
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-expanded"] });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [key]);
  return anchors;
}
