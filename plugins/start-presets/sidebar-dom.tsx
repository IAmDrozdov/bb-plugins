// Finds bb's own sidebar rows and mounts React content inside them; see README.md.
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

type Elements = ReadonlyMap<string, HTMLElement>;
export interface SidebarDom {
  /** bb's own group wrappers by key (`project:<id>`, `threads`), in list order. */
  groups: Elements;
  /** The name part of each group's header, Pinned included (`pinned`). */
  headers: Elements;
  /** The title part of each thread row, by thread id. */
  rows: Elements;
  /** The box around each thread row's title text, by thread id; missing while the thread is being renamed. */
  titles: Elements;
  /** The fold arrow in each group's header, which follows the name; keys as in `headers`. */
  arrows: Elements;
  /** The box bb's thread list scrolls in; null while the sidebar shows something else. */
  list: HTMLElement | null;
  /** The footer item of the notification switch; null while it is in More. */
  bell: HTMLElement | null;
}

export const BELL = '[data-footer-item="plugin:start-presets/notify"]';

const EMPTY: SidebarDom = { groups: new Map(), headers: new Map(), rows: new Map(), titles: new Map(), arrows: new Map(), list: null, bell: null };

function readDom(): SidebarDom {
  const groups = new Map<string, HTMLElement>();
  const headers = new Map<string, HTMLElement>();
  const rows = new Map<string, HTMLElement>();
  const titles = new Map<string, HTMLElement>();
  const arrows = new Map<string, HTMLElement>();
  for (const group of Array.from(document.querySelectorAll<HTMLElement>("[data-sidebar-visibility-group]"))) {
    const key = group.dataset.sidebarVisibilityGroup;
    if (key === undefined || group.dataset.startPresetsThreads !== undefined) continue;
    groups.set(key, group);
    const header = group.querySelector<HTMLElement>('[data-sidebar="group-label"] > span');
    if (header !== null) headers.set(key, header);
  }
  // Pinned is the one group bb does not mark with a key.
  const pinned = Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar="group-label"]')).find(
    (label) => label.closest("[data-sidebar-visibility-group]") === null,
  );
  const pinnedHeader = pinned?.querySelector<HTMLElement>(":scope > span");
  if (pinnedHeader) headers.set("pinned", pinnedHeader);
  for (const [key, header] of headers) {
    const arrow = header.querySelector<HTMLElement>(":scope > button[aria-expanded]");
    if (arrow !== null) arrows.set(key, arrow);
  }
  for (const link of Array.from(document.querySelectorAll<HTMLElement>("a[data-sidebar-thread-id]"))) {
    const id = link.dataset.sidebarThreadId;
    if (id === undefined || link.parentElement === null) continue;
    rows.set(id, link.parentElement);
    const title = link.parentElement.querySelector(".bb-thread-title")?.parentElement;
    if (title) titles.set(id, title);
  }
  const list = document.querySelector('[data-bb-plugin="thread-list"]')?.closest<HTMLElement>('[data-sidebar="content"]') ?? null;
  return { groups, headers, rows, titles, arrows, list, bell: document.querySelector<HTMLElement>(BELL) };
}

const PARTS = ["groups", "headers", "rows", "titles", "arrows"] as const;

const sameDom = (a: SidebarDom, b: SidebarDom): boolean => a.list === b.list && a.bell === b.bell && PARTS.every((part) => sameElements(a[part], b[part]));

function sameElements(a: Elements, b: Elements): boolean {
  const other = [...b];
  return a.size === b.size && [...a].every(([key, element], index) => other[index]?.[0] === key && other[index][1] === element);
}

export function useSidebarDom(): SidebarDom {
  const [dom, setDom] = useState(EMPTY);
  useEffect(() => {
    let frame = 0;
    const sync = () => {
      frame = 0;
      const next = readDom();
      setDom((now) => (sameDom(now, next) ? now : next));
    };
    // The host can replace an entire panel. Detect that as well as row changes,
    // without re-reading every row when an unrelated panel updates.
    const scope = `[data-sidebar-visibility-group], a[data-sidebar-thread-id], [data-sidebar-rename-row], [data-bb-plugin="thread-list"], [data-sidebar="group-label"], ${BELL}`;
    const containsRow = (node: Node) =>
      node instanceof HTMLElement && (node.matches(scope) || (!!node.firstElementChild && !!node.querySelector(scope)));
    const observer = new MutationObserver((changes) => {
      if (frame !== 0) return;
      for (const change of changes) {
        if (change.target instanceof SVGElement) continue;
        if (change.target instanceof Element && change.target.closest(scope)) { frame = requestAnimationFrame(sync); break; }
        if (Array.from(change.addedNodes).some(containsRow) || Array.from(change.removedNodes).some(containsRow)) {
          frame = requestAnimationFrame(sync);
          break;
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    sync();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return dom;
}

/** Renders children in a node of our own inside an element bb owns, or right before it. */
export function Inside({ parent, at, children }: { parent: HTMLElement; at: "start" | "end" | "before"; children: ReactNode }) {
  const [host] = useState(() => {
    const element = document.createElement("span");
    element.style.display = "contents";
    return element;
  });
  useLayoutEffect(() => {
    if (at === "start") parent.prepend(host);
    else if (at === "before") parent.before(host);
    else parent.append(host);
    return () => host.remove();
  }, [parent, at, host]);
  return createPortal(children, host);
}
