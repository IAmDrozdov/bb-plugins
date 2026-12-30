// Task names in bb's "Running background …" card above the composer, made links to their tasks' tab.
import { firstLine } from "./text";

/** bb 0.52 labels the card "Background commands", "Background agents", "Background scripts" or "Background activity". */
const CARD = 'section[aria-label^="Background "]';
export const LINK_ATTR = "data-bbt-task-link";

export interface LinkTarget {
  itemId: string;
  description: string;
  startedAt: number | null;
}

/** The thread pane around a node of the thread's header rows: its nearest ancestor that holds a thread window. */
export function paneOf(node: Element): Element | null {
  for (let element = node.parentElement; element !== null; element = element.parentElement) {
    if (element.querySelector("[data-thread-window]") !== null) return element;
  }
  return null;
}

/**
 * Marks each task name in the pane's background card as a link to its task, newest first as bb lists them.
 * A name inside bb's own toggle button stays part of that button.
 */
export function linkTaskNames(pane: Element, tasks: readonly LinkTarget[]): number {
  const byName = new Map<string, string[]>();
  const newestFirst = [...tasks].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  for (const task of newestFirst) byName.set(task.description, [...(byName.get(task.description) ?? []), task.itemId]);
  let linked = 0;
  for (const card of Array.from(pane.querySelectorAll(CARD))) {
    for (const element of Array.from(card.querySelectorAll<HTMLElement>("[title]"))) {
      const itemId = element.closest("button") === null ? byName.get(firstLine(element.title))?.shift() : undefined;
      if (itemId === undefined) {
        unlink(element);
        continue;
      }
      linked += 1;
      if (element.getAttribute(LINK_ATTR) === itemId) continue;
      element.setAttribute(LINK_ATTR, itemId);
      element.setAttribute("role", "link");
      element.tabIndex = 0;
    }
  }
  return linked;
}

function unlink(element: HTMLElement) {
  if (!element.hasAttribute(LINK_ATTR)) return;
  element.removeAttribute(LINK_ATTR);
  element.removeAttribute("role");
  element.removeAttribute("tabindex");
}

/** Whether a change can affect the card: inside it, or adding nodes that hold one. The streaming timeline does not. */
export function touchesCard(record: MutationRecord): boolean {
  const target = record.target instanceof Element ? record.target : record.target.parentElement;
  if (target?.closest(CARD) != null) return true;
  return Array.from(record.addedNodes).some((node) => node instanceof Element && (node.matches(CARD) || node.querySelector(CARD) !== null));
}

/** Removes every mark this module left in the pane. */
export function unlinkAll(pane: Element) {
  for (const element of Array.from(pane.querySelectorAll<HTMLElement>(`[${LINK_ATTR}]`))) unlink(element);
}

/** The linked task name an event happened on, if any. */
export function linkOf(pane: Element, target: EventTarget | null): HTMLElement | null {
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  const link = element?.closest<HTMLElement>(`[${LINK_ATTR}]`) ?? null;
  return link !== null && pane.contains(link) ? link : null;
}

/** For the `hideCard` setting. A card of scripts alone stays: the sidebar has no rows for them. */
export const HIDE_CARD_CSS = `[data-promptbox-shell] ${CARD}:not([aria-label="Background scripts"]) { display: none; }`;

export const LINK_CSS = `
[${LINK_ATTR}] { cursor: pointer; text-decoration-line: underline; text-decoration-color: transparent; text-underline-offset: 2px; transition: text-decoration-color 150ms ease; }
[${LINK_ATTR}]:hover { text-decoration-color: currentColor; }
[${LINK_ATTR}]:focus-visible { outline: none; border-radius: 3px; box-shadow: 0 0 0 1px var(--ring); }
@media (prefers-reduced-motion: reduce) { [${LINK_ATTR}] { transition: none; } }
`;
