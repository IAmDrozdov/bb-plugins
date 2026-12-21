// The native workflow above the composer has no agent-action slot. Only decorate
// its non-interactive rows. BB's workflow plugin owns its own links and controls.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";
import type { AgentRequest } from "./schema";
import { share } from "./metrics";
import { AgentInspector } from "./agent-details";
import { AnimatedHeight, DURATION_MS } from "./motion";

const CARD = 'section[aria-label="Workflow"]';
const TOGGLE = ':scope > button[aria-label^="Workflow: "][aria-expanded="true"]';
const ROW = "[data-tu-agent]";
const LABEL = ":scope > span[title]";
const LIST = '[data-detail-scroll-area="base"]';
type Selection = { row: HTMLElement; request: AgentRequest };

function paneOf(marker: HTMLElement) {
  for (let p = marker.parentElement; p; p = p.parentElement) {
    if (p.querySelector("[data-thread-window]")) return p;
  }
}

function progress(pane: Element) {
  const phases = new Set<HTMLElement>();
  for (const card of Array.from(pane.querySelectorAll(CARD))) {
    if (!card.querySelector(TOGGLE) || !card.querySelector("[data-detail-scroll]")) continue;
    for (const button of Array.from(card.querySelectorAll<HTMLElement>(LIST + " button[aria-expanded]"))) {
      const match = button
        .querySelector(":scope > span:nth-of-type(2)")
        ?.textContent?.match(/^(\d+)\/(\d+)$/);
      if (!match) continue;
      const value = share(Number(match[1]), Number(match[2]));
      if (button.style.getPropertyValue("--tu-progress") !== value) {
        button.style.setProperty("--tu-progress", value);
        button.dataset.tuPhase = "";
      }
      phases.add(button);
    }
  }
  return phases;
}

function clearPhase(button: HTMLElement) {
  button.style.removeProperty("--tu-progress");
  delete button.dataset.tuPhase;
}

export function linkRows(pane: Element, threadId: string) {
  const rows = new Map<HTMLElement, AgentRequest>();
  for (const card of Array.from(pane.querySelectorAll(CARD))) {
    const name = card.querySelector(TOGGLE)?.getAttribute("aria-label")?.slice("Workflow: ".length);
    if (!name || !card.querySelector("[data-detail-scroll]")) continue;
    const counts = new Map<string, number>();
    for (const label of Array.from(card.querySelectorAll<HTMLElement>(LIST + " div > span[title]"))) {
      const row = label.parentElement;
      if (
        !row ||
        row.tagName !== "DIV" ||
        !row.querySelector(":scope > [data-icon-root]") ||
        row.querySelector(LABEL) !== label ||
        row.closest("button") ||
        (row.hasAttribute("role") && !row.matches(ROW))
      )
        continue;
      const button = row.parentElement?.previousElementSibling;
      const phase = button?.matches("button[aria-expanded]")
        ? (button.querySelector("span")?.textContent ?? null)
        : null;
      const key = JSON.stringify([phase, label.title]);
      const occurrence = counts.get(key) ?? 0;
      counts.set(key, occurrence + 1);
      const request: AgentRequest = {
        threadId,
        label: label.title,
        target: { kind: "card", name, phase, occurrence },
      };
      rows.set(row, request);
      if (row.matches(ROW)) continue;
      row.dataset.tuAgent = "";
      row.setAttribute("role", "button");
      row.setAttribute("aria-expanded", "false");
      row.tabIndex = 0;
    }
  }
  return rows;
}

function unlink(row: HTMLElement) {
  for (const key of ["data-tu-agent", "role", "aria-expanded", "tabindex"]) row.removeAttribute(key);
}

function relevant(record: MutationRecord) {
  const target = record.target;
  if (record.type === "characterData") return !!target.parentElement?.closest("[data-tu-phase]");
  if (!(target instanceof Element) || target.closest("[data-tu-detail]")) return false;
  if (record.type === "attributes")
    return target.matches('button[aria-label^="Workflow: "]') || target.parentElement?.matches(ROW);
  if (target.closest(CARD)) return true;
  return [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)].some(
    (n) => n instanceof HTMLElement && (n.matches(CARD) || (n.firstElementChild && n.querySelector(CARD))),
  );
}

export function WorkflowLinks({ threadId }: ExperimentalThreadHeaderRowProps) {
  const marker = useRef<HTMLSpanElement>(null);
  const [selection, select] = useState<Selection | null>(null);
  const [visible, show] = useState(false);
  const [host] = useState(() => {
    const node = document.createElement("div");
    node.dataset.tuDetail = "";
    return node;
  });
  useEffect(() => {
    const pane = marker.current && paneOf(marker.current);
    if (!pane) return;
    let rows = linkRows(pane, threadId);
    let phases = progress(pane);
    let frame = 0;
    let active: Selection | null = null;
    let timer: ReturnType<typeof setTimeout>;
    function close(immediate = false) {
      clearTimeout(timer);
      active?.row.setAttribute("aria-expanded", "false");
      active = null;
      show(false);
      const remove = () => {
        host.remove();
        select(null);
      };
      if (immediate) remove();
      else timer = setTimeout(remove, DURATION_MS);
    }
    const sync = () => {
      frame = 0;
      const next = linkRows(pane, threadId);
      if (active && JSON.stringify(next.get(active.row)) !== JSON.stringify(active.request)) close(true);
      for (const row of rows.keys()) if (!next.has(row)) unlink(row);
      rows = next;
      const current = progress(pane);
      for (const button of phases) if (!current.has(button)) clearPhase(button);
      phases = current;
    };
    const observer = new MutationObserver((records) => {
      if (!frame && records.some(relevant)) frame = requestAnimationFrame(sync);
    });
    observer.observe(pane, {
      characterData: true,
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["title", "aria-expanded"],
    });
    function activate(event: Event) {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const row = target.closest<HTMLElement>(ROW);
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape" && active && (host.contains(target) || active.row === row)) {
          event.preventDefault();
          active.row.focus();
          close();
          return;
        }
        if ((event.key !== "Enter" && event.key !== " ") || event.repeat) return;
      }
      const request = row && rows.get(row);
      if (!row || !request) return;
      event.preventDefault();
      if (active?.row === row) return close();
      clearTimeout(timer);
      active?.row.setAttribute("aria-expanded", "false");
      active = { row, request };
      row.setAttribute("aria-expanded", "true");
      row.after(host);
      select(active);
      show(true);
      const area = row.closest(LIST);
      if (area) {
        const top = area.scrollTop + row.getBoundingClientRect().top - area.getBoundingClientRect().top - 4;
        if (top > area.scrollTop) area.scrollTop = top;
      }
    }
    pane.addEventListener("click", activate);
    pane.addEventListener("keydown", activate);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      pane.removeEventListener("click", activate);
      pane.removeEventListener("keydown", activate);
      close(true);
      rows.forEach((_, row) => unlink(row));
      phases.forEach(clearPhase);
    };
  }, [threadId, host]);
  return (
    <span hidden ref={marker}>
      <style>{cardCss}</style>
      {selection &&
        createPortal(
          <div data-bb-plugin="thread-usage">
            <AnimatedHeight fromZero collapsed={!visible}>
              <AgentInspector key={JSON.stringify(selection.request)} request={selection.request} />
            </AnimatedHeight>
          </div>,
          host,
        )}
    </span>
  );
}

const cardCss = `
[data-tu-phase] > span:nth-of-type(2) { flex: 1; display:flex; align-items:center; gap:10px; }
[data-tu-phase] > span:nth-of-type(2)::after {
  content:""; height:5px; width:min(30%, 120px); border-radius:4px;
  background:linear-gradient(to right, var(--file-accent) var(--tu-progress), var(--border) var(--tu-progress));
}
[data-tu-phase]:has([data-icon=CircleCheck]) > span:nth-of-type(2)::after { background:var(--success); }
[data-tu-phase]:has([data-icon=X]) > span:nth-of-type(2)::after { background:var(--destructive); }

[data-tu-agent] { cursor: pointer; touch-action: manipulation; font-variant-numeric: tabular-nums; }
[data-tu-agent] > span[title]::after {
  content: ""; display: inline-block; width: 6px; height: 6px; vertical-align: 2px;
  margin: 0 5px 0 8px; border: solid var(--muted-foreground); border-width: 0 1.5px 1.5px 0;
  transform: rotate(-45deg);
}
[data-tu-agent][aria-expanded=true] > span[title]::after { transform: rotate(45deg); }
[data-tu-agent]:hover, [data-tu-agent][aria-expanded=true] { background: var(--surface-recessed); }
[data-tu-agent]:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
[data-tu-agent] > span:last-child span[title] { font-family: inherit; font-size: 11px; color: var(--muted-foreground); }
[data-tu-agent]:has([data-icon=Spinner]) > span[title] { color: var(--file-accent); }
[data-tu-agent] > span:last-child > span:not([title]) { min-width: 46px; }
[data-tu-agent]:has([data-icon=Spinner]) > span:last-child::after { content: "Running"; min-width: 46px; text-align: right; color: var(--file-accent); font-size: 11px; }
@media (max-height: 550px) {
  [data-detail-scroll-area]:has([data-tu-agent], [data-tu-phase]) { max-height: clamp(80px, calc(100dvh - 322px), 200px); }
}
@media (pointer:coarse) { [data-tu-agent] { min-height: 44px; } }
[data-detail-scroll-area]:has([data-tu-agent]) { container-type:inline-size; }
@container (max-width: 520px) {
  [data-tu-agent] { flex-wrap:wrap; row-gap:0; }
  [data-tu-agent] > span[title] { flex:1; }
  [data-tu-agent] > span:last-child { width:100%; padding-left:22px; justify-content:space-between; }
  [data-tu-agent] > span:last-child span[title] { white-space: normal; }
}
`;
