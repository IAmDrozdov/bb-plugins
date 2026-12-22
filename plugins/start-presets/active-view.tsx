// The «Активные чаты» section of the New thread screen: the threads to look at now, one tile each.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  experimental_Icon as Icon,
  experimental_ThreadActionsContextMenu as ThreadContextMenu,
  experimental_useSidebarThreads,
  useBbNavigate,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { activeRows, hasFolded, SHOWN_AT_FIRST, type ActiveRow } from "./active";
import { markReady, stateOf, sumActivity, type Activity } from "./activity";
import { useAsking } from "./asking";
import { useReady } from "./ready";
import { Dots, DOTS_CSS, GroupActivity, ORDER, STATES } from "./dots";
import { AnimatedHeight, DURATION_MS, EASE, useReducedMotion } from "./motion";
import { ago } from "./recent";
import { useNow } from "./recent-view";

// The link is stretched over the whole tile, so the thread picker next to it is no button inside a link.
// Columns follow the section's own width: it is narrow in a split, too.
// «Ещё N» sits on the line of bb's section title; where that section is not found it stays in the flow above the tiles.
const SECTION = "section:has(> [data-bb-plugin-root] > [data-start-presets-active])";
const CSS = `
[data-start-presets-active] { min-width: 0; }
/* The query container wraps only the tiles: «Ещё N» must find the section as its containing block. */
[data-start-presets-active-box] { container: start-presets-active / inline-size; min-width: 0; }
${SECTION} { position: relative; }
${SECTION} [data-start-presets-active-more] { position: absolute; top: -1px; right: 0; }
[data-start-presets-active-grid] { position: relative; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); grid-auto-rows: 1fr; gap: 6px; margin: 0; padding: 0; list-style: none; }
[data-start-presets-active-chat] { position: relative; display: grid; grid-template-columns: auto minmax(0, 1fr); align-content: center; column-gap: 9px; box-sizing: border-box; min-width: 0; min-height: 48px; padding: 6px 12px 6px 11px; border: 1px solid var(--border); border-radius: 11px; background-color: var(--card); }
[data-start-presets-active-chat] > :not([data-start-presets-active-gutter]) { grid-column: 2; grid-row: 1; min-width: 0; }
[data-start-presets-active-chat]:has([data-start-presets-active-link]:active) { background-image: linear-gradient(var(--state-hover), var(--state-hover)); }
@media (hover: hover) { [data-start-presets-active-chat]:hover { background-image: linear-gradient(var(--state-hover), var(--state-hover)); } }
[data-start-presets-active-link] { display: block; min-width: 0; outline: none; color: var(--foreground); cursor: pointer; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
[data-start-presets-active-link]::after { content: ""; position: absolute; inset: -1px; border-radius: 11px; }
[data-start-presets-active-link]:focus-visible::after { outline: 2px solid var(--ring); outline-offset: -2px; }
[data-start-presets-active-title] { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 500; line-height: 18px; }
[data-start-presets-active-chat="idle"] [data-start-presets-active-title] { font-weight: 400; }
[data-start-presets-active-meta] { display: flex; gap: 4px; min-width: 0; margin-top: 2px; color: var(--muted-foreground); font-size: 12px; line-height: 16px; }
[data-start-presets-active-project] { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-start-presets-active-ago] { flex-shrink: 0; font-variant-numeric: tabular-nums; }
[data-start-presets-active-project] + [data-start-presets-active-ago]::before { content: "·"; margin-right: 4px; }
[data-start-presets-active-gutter] { grid-column: 1; grid-row: 1; display: flex; align-items: center; align-self: start; justify-content: center; min-width: 14px; height: 18px; }
[data-start-presets-active] [data-start-presets-summary] { position: relative; z-index: 1; display: inline-flex; align-items: center; justify-content: center; min-width: 0; min-height: 22px; margin: 0 -5px; padding: 0 6px; border-radius: 999px; background: color-mix(in oklab, var(--foreground) 7%, transparent); cursor: pointer; touch-action: manipulation; }
[data-start-presets-active] [data-start-presets-summary]:is(:hover, :focus-visible, [aria-expanded="true"]) { background: color-mix(in oklab, var(--foreground) 14%, transparent); }
[data-start-presets-active] [data-start-presets-summary]:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
[data-start-presets-active] [data-start-presets-summary] [data-start-presets-dots] { margin-left: 0; }
[data-start-presets-active-gone] { position: absolute; margin: 0; pointer-events: none; animation: start-presets-active-out ${DURATION_MS}ms ${EASE} forwards; }
@keyframes start-presets-active-out { to { opacity: 0; transform: scale(0.96); } }
[data-start-presets-active-note] { color: var(--muted-foreground); font-size: 14px; line-height: 20px; }
[data-start-presets-active-more] { position: relative; display: flex; align-items: center; gap: 6px; width: fit-content; height: 21px; margin-left: auto; padding: 0 4px 0 8px; border-radius: 999px; color: var(--muted-foreground); font-size: 12px; line-height: 16px; cursor: pointer; touch-action: manipulation; animation: start-presets-active-in ${DURATION_MS}ms ${EASE}; }
@keyframes start-presets-active-in { from { opacity: 0; } }
[data-start-presets-active-more]:is(:hover, :active) { background: var(--state-hover); color: var(--foreground); }
[data-start-presets-active-more]:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
[data-start-presets-active-arrow] { display: inline-flex; transition: transform ${DURATION_MS}ms ${EASE}; }
[data-start-presets-active-arrow] svg { width: 12px; height: 12px; }
[data-start-presets-active-more][aria-expanded="true"] [data-start-presets-active-arrow] { transform: rotate(180deg); }
@container start-presets-active (max-width: 620px) { [data-start-presets-active-grid] { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@container start-presets-active (max-width: 480px) { [data-start-presets-active-grid] { grid-template-columns: minmax(0, 1fr); grid-auto-rows: auto; } }
/* No hover to show the full name: a long one wraps to a second line. */
@media (hover: none) { [data-start-presets-active-title] { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; white-space: normal; overflow-wrap: anywhere; } }
@media (pointer: coarse) {
  [data-start-presets-active] [data-start-presets-summary]::before { content: ""; position: absolute; inset: -10px -8px; }
  [data-start-presets-active-more] { font-size: 13px; }
  [data-start-presets-active-more]::before { content: ""; position: absolute; inset: -11px 0; }
}
@media (prefers-reduced-motion: reduce) {
  [data-start-presets-active-gone] { animation-duration: 1ms; }
  [data-start-presets-active-more] { animation: none; }
  [data-start-presets-active-arrow] { transition: none; }
}
`;

type Row = ActiveRow<PluginSidebarThread>;
interface Shown {
  row: Row;
  project: string | undefined;
  age: string;
}
interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const words = (counts: Activity): string => ORDER.filter((state) => counts[state] > 0).map((state) => `${STATES[state].label}: ${counts[state]}`).join(", ");

function Text({ row, project, age }: Shown) {
  return (
    <>
      <span data-start-presets-active-title="">{row.thread.displayTitle}</span>
      <span className="sr-only">{words(row.counts)}</span>
      <span data-start-presets-active-meta="">
        {project === undefined ? null : <span data-start-presets-active-project="">{project}</span>}
        <span data-start-presets-active-ago="">{age}</span>
      </span>
    </>
  );
}

interface TileProps extends Shown {
  /** Under the fold of the list while it shows six rows. */
  hidden: boolean;
  register: (id: string, element: HTMLElement | null) => void;
}

const sameThread = (a: PluginSidebarThread, b: PluginSidebarThread | undefined): boolean =>
  b !== undefined && a.id === b.id && a.displayTitle === b.displayTitle && a.href === b.href && stateOf(a) === stateOf(b);

const sameTile = (a: TileProps, b: TileProps): boolean =>
  a.project === b.project &&
  a.age === b.age &&
  a.hidden === b.hidden &&
  a.register === b.register &&
  a.row.state === b.row.state &&
  sameThread(a.row.thread, b.row.thread) &&
  ORDER.every((state) => a.row.counts[state] === b.row.counts[state]) &&
  a.row.members.length === b.row.members.length &&
  a.row.members.every((thread, index) => sameThread(thread, b.row.members[index]));

const Tile = memo(function Tile({ row, project, age, hidden, register }: TileProps) {
  const navigate = useBbNavigate();
  const { thread, counts, members } = row;
  const place = useCallback((element: HTMLLIElement | null) => register(thread.id, element), [register, thread.id]);
  // bb routes plain links only in its own markup; here one would reload the app.
  const open = (event: MouseEvent) => {
    if (event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate.toThread(thread.id, { split: event.metaKey || event.ctrlKey });
  };
  const facts = [project, words(counts)].filter(Boolean).join(" · ");
  return (
    <li ref={place} data-start-presets-active-chat={row.state} inert={hidden || undefined}>
      <ThreadContextMenu thread={thread}>
        <a data-start-presets-active-link="" href={thread.href} draggable={false} onClick={open} title={facts === "" ? thread.displayTitle : `${thread.displayTitle}\n${facts}`}>
          <Text row={row} project={project} age={age} />
        </a>
      </ThreadContextMenu>
      <span data-start-presets-active-gutter="" aria-hidden={hasFolded(row) ? undefined : true}>
        {hasFolded(row) ? <GroupActivity activity={counts} threads={members} /> : <Dots activity={counts} />}
      </span>
    </li>
  );
}, sameTile);

/** Where the tiles are, so that a change of order moves them instead of swapping them. */
function useGrid(shown: readonly Shown[], reduce: boolean) {
  const grid = useRef<HTMLUListElement>(null);
  const elements = useRef(new Map<string, HTMLElement>());
  const boxes = useRef<ReadonlyMap<string, Box>>(new Map());
  const flights = useRef(new Map<string, Animation>());
  const latest = useRef(shown);
  const drawn = useRef<readonly Shown[] | null>(null);
  const [cut, setCut] = useState<number | null>(null);
  const [gone, setGone] = useState<readonly (Shown & { box: Box })[]>([]);

  const register = useCallback((id: string, element: HTMLElement | null) => {
    if (element === null) elements.current.delete(id);
    else elements.current.set(id, element);
  }, []);

  /** Reads every tile's place and the height that shows the first six. */
  const measure = useCallback(() => {
    const rows = latest.current;
    const next = new Map<string, Box>();
    for (const { row } of rows) {
      const element = elements.current.get(row.thread.id);
      if (element !== undefined) next.set(row.thread.id, { x: element.offsetLeft, y: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight });
    }
    const last = next.get(rows[SHOWN_AT_FIRST - 1]?.row.thread.id ?? "");
    setCut(rows.length > SHOWN_AT_FIRST && last !== undefined ? last.y + last.height : null);
    return next;
  }, []);

  const fly = (id: string, element: HTMLElement, from: Keyframe) => {
    const flight = element.animate([from, { opacity: 1, transform: "none" }], { duration: DURATION_MS, easing: EASE });
    flights.current.set(id, flight);
    const land = () => {
      if (flights.current.get(id) === flight) flights.current.delete(id);
    };
    flight.finished.then(land, land);
  };

  useLayoutEffect(() => {
    latest.current = shown;
    const before = boxes.current;
    const after = measure();
    boxes.current = after;
    const previous = drawn.current;
    drawn.current = shown;
    // Nothing moves on the first paint.
    if (reduce || previous === null) return;
    for (const [id, box] of after) {
      const element = elements.current.get(id);
      const was = before.get(id);
      if (element === undefined || typeof element.animate !== "function") continue;
      if (was === undefined) fly(id, element, { opacity: 0, transform: "scale(0.96)" });
      else if (was.x !== box.x || was.y !== box.y) {
        // A tile still on its way starts from where it is now.
        const flight = flights.current.get(id);
        const offset = flight === undefined ? null : new DOMMatrixReadOnly(getComputedStyle(element).transform);
        flight?.cancel();
        fly(id, element, { opacity: 1, transform: `translate(${was.x - box.x + (offset?.m41 ?? 0)}px, ${was.y - box.y + (offset?.m42 ?? 0)}px)` });
      }
    }
    const left = previous.flatMap((tile) => {
      const box = before.get(tile.row.thread.id);
      return box === undefined || after.has(tile.row.thread.id) ? [] : [{ ...tile, box }];
    });
    if (left.length > 0) setGone((now) => [...now.filter((old) => left.every((tile) => tile.row.thread.id !== old.row.thread.id)), ...left]);
  });

  // The window got wider or narrower: tiles are in new places, and that is no move to animate.
  useLayoutEffect(() => {
    const element = grid.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      boxes.current = measure();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure]);

  const forget = useCallback((id: string) => setGone((now) => now.filter((tile) => tile.row.thread.id !== id)), []);
  return { grid, register, cut, gone, forget };
}

// Module scope: switching the project in the composer remounts the section.
let keptOpen = false;

export function ActiveChats() {
  const { threads, projects, status } = experimental_useSidebarThreads();
  const asking = useAsking(threads);
  const now = useNow();
  const reduce = useReducedMotion();
  const [open, setOpen] = useState(keptOpen);

  const ready = useReady();
  const rows = useMemo(() => activeRows(markReady(threads, ready), asking, now), [threads, ready, asking, now]);
  const shown = useMemo(() => {
    const names = new Map(projects.filter((project) => !project.isPersonal).map((project) => [project.id, project.name]));
    return rows.map((row): Shown => ({ row, project: names.get(row.thread.projectId), age: ago(row.at, now) }));
  }, [rows, projects, now]);
  const { grid, register, cut, gone, forget } = useGrid(shown, reduce);

  const more = rows.length - SHOWN_AT_FIRST;
  const toggle = () => {
    keptOpen = !open;
    setOpen(!open);
  };
  // Six rows or fewer: the next longer list starts folded again.
  useEffect(() => {
    if (status !== "ready" || more > 0 || !open) return;
    keptOpen = false;
    setOpen(false);
  }, [status, more, open]);

  const listed = new Set(rows.map((row) => row.thread.id));
  const leaving = gone.filter((tile) => !listed.has(tile.row.thread.id));
  const note = status === "loading" ? "Загружаю…" : status === "error" ? "Не удалось загрузить чаты." : "Активных чатов сейчас нет.";
  return (
    <div data-start-presets-active="">
      <style>{DOTS_CSS + CSS}</style>
      {more > 0 || open ? (
        <button type="button" data-start-presets-active-more="" aria-expanded={open} onClick={toggle}>
          {open ? "Свернуть" : `Ещё ${more}`}
          {open ? null : <Dots activity={sumActivity(rows.slice(SHOWN_AT_FIRST).map((row) => row.counts))} />}
          <span data-start-presets-active-arrow="" aria-hidden>
            <Icon name="ChevronDown" />
          </span>
        </button>
      ) : null}
      <div data-start-presets-active-box="">
      <AnimatedHeight limit={open || cut === null ? undefined : cut}>
        <ul ref={grid} data-start-presets-active-grid="">
          {shown.map((tile, index) => (
            <Tile key={tile.row.thread.id} {...tile} hidden={!open && index >= SHOWN_AT_FIRST} register={register} />
          ))}
          {leaving.map((tile) => (
            <li
              key={`gone ${tile.row.thread.id}`}
              data-start-presets-active-chat={tile.row.state}
              data-start-presets-active-gone=""
              aria-hidden
              inert
              style={{ left: tile.box.x, top: tile.box.y, width: tile.box.width, height: tile.box.height }}
              onAnimationEnd={() => forget(tile.row.thread.id)}
            >
              <span data-start-presets-active-link="">
                <Text {...tile} />
              </span>
              <span data-start-presets-active-gutter="">
                <Dots activity={tile.row.counts} />
              </span>
            </li>
          ))}
        </ul>
        {rows.length > 0 || leaving.length > 0 ? null : (
          <p data-start-presets-active-note="" role={status === "error" ? "alert" : undefined}>
            {note}
          </p>
        )}
      </AnimatedHeight>
      </div>
    </div>
  );
}
