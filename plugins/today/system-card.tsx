// «Система»: what takes the CPU and the memory, process by process in launch order, beside the «Диск» tab.
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { DiskCard } from "./disk-card";
import { formatBytes } from "./disk-model";
import { message, useLoad } from "./live";
import { OPEN_EVENT, OPEN_KEY } from "./optimize-hint";
import { OptimizePane } from "./optimize-card";
import { Fold, Placeholder, Problem, Section, TabbedSection, useTabShown } from "./section";
import type { rpcContract, SystemNode, SystemView } from "./server";
import { ceilingFor, findInTree, nearestSample, ofCores, position, SAMPLE_MS, sparkPath, sparkY, type Found } from "./system-chart";
import { squarify } from "./treemap";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const TOP_ROWS = 12;
const CHILD_ROWS = 8;
const TILES = 11;
/** A process below this share of the map joins «Остальные»: thinner tiles only add noise. */
const MIN_SHARE = 0.02;
const motion = "duration-[350ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none";
const EASING = "cubic-bezier(0.32,0.72,0,1)";
const clock = new Intl.DateTimeFormat("ru", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const number = (value: number, digits: number) =>
  value.toLocaleString("ru-RU", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const percent = (value: number) => `${number(value, value >= 100 ? 0 : 1)} %`;

function count(n: number, one: string, few: string, many: string) {
  const tens = n % 100;
  const ones = n % 10;
  return `${n} ${tens >= 11 && tens <= 14 ? many : ones === 1 ? one : ones >= 2 && ones <= 4 ? few : many}`;
}
const processes = (n: number) => count(n, "процесс", "процесса", "процессов");

/** One tint per name, the same on its tile and its row. */
const TONES = [
  { mark: "bg-sky-500/15 text-sky-700 dark:text-sky-300", tile: "bg-sky-500/10 hover:bg-sky-500/15" },
  { mark: "bg-orange-500/15 text-orange-700 dark:text-orange-300", tile: "bg-orange-500/10 hover:bg-orange-500/15" },
  { mark: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300", tile: "bg-emerald-500/10 hover:bg-emerald-500/15" },
  { mark: "bg-violet-500/15 text-violet-700 dark:text-violet-300", tile: "bg-violet-500/10 hover:bg-violet-500/15" },
  { mark: "bg-amber-500/15 text-amber-700 dark:text-amber-300", tile: "bg-amber-500/10 hover:bg-amber-500/15" },
  { mark: "bg-pink-500/15 text-pink-700 dark:text-pink-300", tile: "bg-pink-500/10 hover:bg-pink-500/15" },
  { mark: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300", tile: "bg-cyan-500/10 hover:bg-cyan-500/15" },
  { mark: "bg-lime-500/15 text-lime-700 dark:text-lime-300", tile: "bg-lime-500/10 hover:bg-lime-500/15" },
  { mark: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300", tile: "bg-indigo-500/10 hover:bg-indigo-500/15" },
  { mark: "bg-rose-500/15 text-rose-700 dark:text-rose-300", tile: "bg-rose-500/10 hover:bg-rose-500/15" },
];
function tone(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return TONES[Math.abs(hash) % TONES.length]!;
}

/** Reads the view every few seconds while its tab shows, and at once when what it asks for changes. */
function useSystemView(input: { at: number | null; open: string[]; series: boolean }, shown: boolean) {
  const rpc = useRpc<typeof rpcContract>();
  /** The view and the moment it was asked for: a held moment that has aged out comes back as another. */
  const [result, setResult] = useState<{ view: SystemView; asked: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(input);
  latest.current = input;
  const newest = useRef(0);
  const key = JSON.stringify(input);
  useEffect(() => {
    if (!shown) return;
    let stopped = false;
    let round = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The next read is counted from the end of this one: a slow answer never stacks reads up.
    const loop = async () => {
      const mine = ++round;
      clearTimeout(timer);
      if (document.visibilityState === "visible") {
        const read = ++newest.current;
        const asked = latest.current;
        try {
          const view = await rpc.call("system_view", asked);
          if (read === newest.current && !stopped) {
            setResult({ view, asked: asked.at });
            setError(null);
          }
        } catch (cause) {
          if (read === newest.current && !stopped) setError(message(cause));
        }
      }
      if (!stopped && mine === round) timer = setTimeout(() => void loop(), SAMPLE_MS);
    };
    void loop();
    const onVisible = () => {
      if (document.visibilityState === "visible") void loop();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [shown, key, rpc]);
  return { data: result?.view ?? null, asked: result?.asked ?? null, error };
}

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

type SortKey = "name" | "cpu" | "mem" | "gpu";
interface Sort {
  by: SortKey;
  dir: 1 | -1;
}

interface ListState {
  samples: number[];
  /** The sample the sparklines mark; null: none. */
  mark: number | null;
  /** Values come from the series at `mark` (a hover), not from the rows. */
  preview: boolean;
  ceiling: number;
  spark: boolean;
  compare: (a: SystemNode, b: SystemNode) => number;
  open: Set<string>;
  found: Found | null;
  toggle: (key: string) => void;
  pointer: {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerLeave: () => void;
    onPointerCancel: () => void;
  } | null;
}
const ListContext = createContext<ListState | null>(null);
const useList = () => useContext(ListContext)!;

/** Children mount when a row unfolds and unmount after it folds, so a closed tree costs nothing. */
function Expand({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      // Two frames: the fold first lays out closed, then its height can move.
      let inner = 0;
      const outer = requestAnimationFrame(() => {
        inner = requestAnimationFrame(() => setShown(true));
      });
      return () => {
        cancelAnimationFrame(outer);
        cancelAnimationFrame(inner);
      };
    }
    setShown(false);
    const timer = setTimeout(() => setMounted(false), 400);
    return () => clearTimeout(timer);
  }, [open]);
  return mounted ? <Fold open={shown}>{children}</Fold> : null;
}

/** Rows that change places slide there instead of jumping. */
function useReorder(order: string[]) {
  const box = useRef<HTMLDivElement>(null);
  const committed = useRef(order);
  const before = useRef<Map<string, number> | null>(null);
  const moved = order.length !== committed.current.length || order.some((key, index) => key !== committed.current[index]);
  if (moved && box.current !== null && before.current === null) {
    before.current = new Map();
    for (const child of Array.from(box.current.children)) {
      const element = child as HTMLElement;
      if (element.dataset.key) before.current.set(element.dataset.key, element.offsetTop);
    }
  }
  useLayoutEffect(() => {
    committed.current = order;
    const old = before.current;
    before.current = null;
    if (old === null || box.current === null || reducedMotion()) return;
    for (const child of Array.from(box.current.children)) {
      const element = child as HTMLElement;
      const from = element.dataset.key === undefined ? undefined : old.get(element.dataset.key);
      if (from === undefined || from === element.offsetTop || typeof element.animate !== "function") continue;
      element.animate([{ transform: `translateY(${from - element.offsetTop}px)` }, { transform: "none" }], { duration: 350, easing: EASING });
    }
  });
  return box;
}

const initialOf = (name: string) => /[\p{L}\p{N}]/u.exec(name)?.[0]?.toUpperCase() ?? "•";

function Mark({ name }: { name: string }) {
  const initial = initialOf(name);
  return (
    <span aria-hidden className={cn("flex size-7 shrink-0 items-center justify-center rounded-[8px] text-[13px] font-semibold", tone(name).mark)}>
      {initial}
    </span>
  );
}

/** A process row keeps its PID beside the count: sibling sessions of one program share a name. */
function subtitle(node: SystemNode): string {
  const pid = node.pid !== null && (node.count === 1 || node.key.startsWith("p:")) ? `PID ${node.pid}` : null;
  const parts = [node.via, pid, node.count > 1 ? processes(node.count) : null];
  return parts.filter(Boolean).join(" · ");
}

/** A quiet row's flat line depends on the samples alone: built once per read for every quiet row. */
const quietPaths = new WeakMap<number[], ReturnType<typeof sparkPath>>();
function quietPath(samples: number[]) {
  let path = quietPaths.get(samples);
  if (path === undefined) quietPaths.set(samples, (path = sparkPath(samples, null, 1)));
  return path;
}

const Spark = memo(function Spark({ cpu }: { cpu: number[] | null }) {
  const list = useList();
  const path = useMemo(() => (cpu === null ? quietPath(list.samples) : sparkPath(list.samples, cpu, list.ceiling)), [list.samples, cpu, list.ceiling]);
  const end = list.samples[list.samples.length - 1];
  const at = list.mark === null ? undefined : list.samples[list.mark];
  const dot =
    at === undefined || end === undefined ? null : { x: position(at, end) * 100, y: sparkY(cpu?.[list.mark!] ?? 0, list.ceiling) };
  return (
    <div className="today-sys-spark relative h-9 cursor-crosshair touch-pan-y text-blue-500" {...list.pointer}>
      <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden className="absolute inset-0 size-full overflow-visible">
        <path d={path.area} className="fill-current opacity-[0.12]" />
        <path d={path.line} className="fill-none stroke-current" strokeWidth={1.6} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      {dot === null ? null : (
        <span
          aria-hidden
          style={{ left: `${dot.x}%`, top: `${dot.y}%` }}
          className="absolute size-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-current ring-[1.5px] ring-card"
        />
      )}
    </div>
  );
});

function Row({ node, depth, open }: { node: SystemNode; depth: number; open: boolean }) {
  const list = useList();
  const fromSeries = list.preview && list.mark !== null && node.cpuSeries != null;
  const cpu = fromSeries ? (node.cpuSeries![list.mark!] ?? 0) : node.cpu;
  const mem = fromSeries && node.memSeries != null ? (node.memSeries[list.mark!] ?? 0) * MIB : node.mem;
  const expandable = node.children.length > 0;
  const hit = list.found?.hits.has(node.key) ?? false;
  const label = (
    <>
      {depth === 0 ? <Mark name={node.name} /> : null}
      <span className="min-w-0 text-left">
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate font-medium" title={node.name}>
            {node.name}
          </span>
          {expandable ? (
            <Icon name="ChevronRight" className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", motion, open && "rotate-90")} />
          ) : null}
        </span>
        <span className="block truncate text-xs text-muted-foreground">{subtitle(node)}</span>
      </span>
    </>
  );
  const name = "today-sys-name flex min-w-0 items-center gap-2.5 rounded-lg py-1.5 text-sm";
  return (
    <div
      style={{ "--depth": depth } as CSSProperties}
      className={cn("today-sys-row relative grid items-center gap-x-4", list.spark ? "today-sys-with-spark" : "today-sys-plain", depth > 0 && "today-sys-child", hit && "today-sys-hit")}
    >
      {expandable ? (
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${node.name}, ${subtitle(node)}`}
          onClick={() => list.toggle(node.key)}
          className={cn(name, "hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}
        >
          {label}
        </button>
      ) : (
        <div className={name}>{label}</div>
      )}
      {list.spark ? <Spark cpu={node.cpuSeries ?? null} /> : null}
      <span className="today-sys-cpu text-right text-sm tabular-nums">{percent(cpu)}</span>
      {list.spark ? <span className="today-sys-gpu text-right text-sm tabular-nums">{list.preview || node.gpu === null ? "—" : node.gpu < 0.1 ? "0 %" : percent(node.gpu)}</span> : null}
      <span className="today-sys-mem text-right text-sm tabular-nums">{formatBytes(mem)}</span>
    </div>
  );
}

function Branch({ node, depth }: { node: SystemNode; depth: number }) {
  const list = useList();
  const open = list.open.has(node.key);
  return (
    <div data-key={node.key} className="border-b border-border/50 last:border-b-0">
      <Row node={node} depth={depth} open={open} />
      {node.children.length > 0 ? (
        <Expand open={open}>
          <Rows nodes={node.children} depth={depth + 1} limit={CHILD_ROWS} />
        </Expand>
      ) : null}
    </div>
  );
}

function Rows({ nodes, depth, limit }: { nodes: SystemNode[]; depth: number; limit: number }) {
  const list = useList();
  const [all, setAll] = useState(false);
  const sorted = useMemo(
    () => nodes.filter((node) => list.found === null || list.found.shown.has(node.key)).sort(list.compare),
    [nodes, list.found, list.compare],
  );
  const shown = all || list.found !== null ? sorted : sorted.slice(0, limit);
  const box = useReorder(shown.map((node) => node.key));
  const more = sorted.length - limit;
  return (
    <div className={cn("relative", depth > 0 && "border-t border-border/50")}>
      <div ref={box} className="relative">
        {shown.map((node) => (
          <Branch key={node.key} node={node} depth={depth} />
        ))}
      </div>
      {more > 0 && list.found === null ? (
        <button
          type="button"
          onClick={() => setAll((was) => !was)}
          style={{ "--depth": depth } as CSSProperties}
          className="today-sys-more inline-flex min-h-8 items-center gap-1 rounded-md px-1.5 text-[13px] font-medium text-blue-600 hover:bg-accent/50 dark:text-blue-400"
        >
          <Icon name="ChevronDown" className={cn("size-3.5 transition-transform", motion, all && "rotate-180")} />
          {all ? "Свернуть" : depth === 0 ? `Показать все · ${sorted.length}` : `Ещё ${more}`}
        </button>
      ) : null}
    </div>
  );
}

function SortButton({ sort, by, label, onSort, className }: { sort: Sort; by: SortKey; label: string; onSort: (sort: Sort) => void; className?: string }) {
  const active = sort.by === by;
  return (
    <button
      type="button"
      onClick={() => onSort({ by, dir: active ? (sort.dir === 1 ? -1 : 1) : by === "name" ? 1 : -1 })}
      aria-label={`Сортировать: ${label}`}
      aria-pressed={active}
      className={cn(
        "inline-flex min-h-8 items-center gap-1 rounded-md text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
        className,
      )}
    >
      {label}
      <Icon name="ArrowDown" className={cn("size-3 transition-[transform,opacity]", motion, active ? "opacity-100" : "opacity-0", active && sort.dir === 1 && "rotate-180")} />
    </button>
  );
}

const comparer = (sort: Sort) => (a: SystemNode, b: SystemNode) =>
  sort.by === "name" ? sort.dir * a.name.localeCompare(b.name, "ru") : sort.dir * ((a[sort.by] ?? 0) - (b[sort.by] ?? 0)) || a.name.localeCompare(b.name, "ru");

/** The time axis over the sparklines: hover or drag to look back, click to hold a moment. */
function Ruler({ label, onPin }: { label: string | null; onPin: (index: number) => void }) {
  const list = useList();
  const end = list.samples[list.samples.length - 1];
  const at = list.mark === null ? undefined : list.samples[list.mark];
  const x = at === undefined || end === undefined ? null : position(at, end) * 100;
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Момент на графиках CPU"
      aria-valuemin={0}
      aria-valuemax={Math.max(0, list.samples.length - 1)}
      aria-valuenow={list.mark ?? Math.max(0, list.samples.length - 1)}
      aria-valuetext={label ?? "сейчас"}
      onKeyDown={(event) => {
        const last = list.samples.length - 1;
        const from = list.mark ?? last;
        const next = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: last }[event.key];
        if (next === undefined || last < 0) return;
        event.preventDefault();
        onPin(Math.min(last, Math.max(0, next)));
      }}
      {...list.pointer}
      className="today-sys-ruler relative flex h-8 cursor-crosshair touch-pan-y items-center justify-between rounded-md text-[11.5px] text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className={cn(label && "invisible")}>−10 мин</span>
      <span className={cn("font-medium", label && "invisible")}>CPU · −5 мин</span>
      <span className={cn(label && "invisible")}>сейчас</span>
      {label === null || x === null ? null : (
        <span
          style={{ left: `clamp(2.25rem, ${x}%, 100% - 2.25rem)` }}
          className="absolute -translate-x-1/2 rounded-md bg-blue-500/10 px-1.5 font-medium tabular-nums text-blue-600 dark:text-blue-400"
        >
          {label}
        </span>
      )}
    </div>
  );
}

function ProcessList({
  view,
  nodes,
  sort,
  onSort,
  open,
  onToggle,
  found,
  spark,
  footer,
}: {
  view: SystemView;
  nodes: SystemNode[];
  sort: Sort;
  onSort: (sort: Sort) => void;
  open: Set<string>;
  onToggle: (key: string) => void;
  found: Found | null;
  spark: { mark: number | null; preview: boolean; label: string | null; onHover: (index: number | null) => void; onPin: (index: number) => void } | null;
  footer: ReactNode;
}) {
  const compare = useMemo(() => comparer(sort), [sort]);
  const dragging = useRef<number | null>(null);
  // Rows a search unfolded and the user folded again; a new search starts clean.
  const [shut, setShut] = useState<Set<string>>(() => new Set());
  const query = found?.query ?? "";
  useEffect(() => setShut((set) => (set.size === 0 ? set : new Set())), [query]);
  const unfolded = useMemo(() => {
    if (found === null) return open;
    const all = new Set(open);
    for (const key of found.expanded) if (!shut.has(key)) all.add(key);
    return all;
  }, [open, found, shut]);
  const toggle = useMemo(
    () => (key: string) => {
      if (found === null || !found.expanded.has(key)) return onToggle(key);
      const folding = unfolded.has(key);
      setShut((set) => {
        const next = new Set(set);
        if (folding) next.add(key);
        else next.delete(key);
        return next;
      });
      if (folding && open.has(key)) onToggle(key);
    },
    [found, unfolded, open, onToggle],
  );
  const hover = spark?.onHover;
  const pin = spark?.onPin;
  const samples = view.samples;
  const pointer = useMemo(() => {
    if (hover === undefined || pin === undefined) return null;
    const index = (event: ReactPointerEvent<HTMLElement>) => {
      const box = event.currentTarget.getBoundingClientRect();
      return nearestSample(samples, box.width > 0 ? (event.clientX - box.left) / box.width : 1);
    };
    return {
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.button !== 0) return;
        dragging.current = event.pointerId;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        hover(index(event));
      },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
        if (dragging.current === event.pointerId || event.pointerType === "mouse") hover(index(event));
      },
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
        if (dragging.current !== event.pointerId) return;
        dragging.current = null;
        const at = index(event);
        if (at !== null) pin(at);
      },
      onPointerLeave: () => {
        if (dragging.current === null) hover(null);
      },
      onPointerCancel: () => {
        dragging.current = null;
        hover(null);
      },
    };
  }, [hover, pin, samples]);
  const ceiling = useMemo(() => {
    const values: number[] = [];
    const walk = (list: SystemNode[]) => {
      for (const node of list) {
        if (node.cpuSeries) values.push(...node.cpuSeries);
        if (unfolded.has(node.key)) walk(node.children);
      }
    };
    walk(nodes);
    return ceilingFor(values);
  }, [nodes, unfolded]);
  const state = useMemo<ListState>(
    () => ({
      samples,
      mark: spark?.mark ?? null,
      preview: spark?.preview ?? false,
      ceiling,
      spark: spark !== null,
      compare,
      open: unfolded,
      found,
      toggle,
      pointer,
    }),
    [samples, spark?.mark, spark?.preview, ceiling, spark, compare, unfolded, found, toggle, pointer],
  );
  const empty = found !== null && found.shown.size === 0;
  return (
    <ListContext.Provider value={state}>
      <div className="today-sys-list min-w-0" aria-label="Процессы">
        <div className={cn("today-sys-head grid items-center gap-x-4 border-b border-border/60", spark ? "today-sys-with-spark" : "today-sys-plain")}>
          <SortButton sort={sort} by="name" label="Процесс" onSort={onSort} className="justify-self-start" />
          {spark ? <Ruler label={spark.label} onPin={spark.onPin} /> : null}
          <SortButton sort={sort} by="cpu" label="CPU" onSort={onSort} className="today-sys-cpu justify-self-end" />
          {spark ? <SortButton sort={sort} by="gpu" label="Видео" onSort={onSort} className="today-sys-gpu justify-self-end" /> : null}
          <SortButton sort={sort} by="mem" label="RAM" onSort={onSort} className="today-sys-mem justify-self-end" />
        </div>
        {empty ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Нет совпадений. Попробуйте имя или PID.</p>
        ) : (
          <Rows nodes={nodes} depth={0} limit={TOP_ROWS} />
        )}
        <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
          {footer}
        </div>
      </div>
    </ListContext.Provider>
  );
}

function SearchField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="today-sys-search relative flex w-44 items-center">
      <Icon name="Search" className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Поиск"
        aria-label="Поиск по имени или PID"
        autoComplete="off"
        spellCheck={false}
        className="h-8 w-full rounded-lg border border-border/60 bg-muted/40 pl-8 pr-8 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-search-cancel-button]:hidden"
      />
      <button
        type="button"
        aria-label="Очистить поиск"
        onClick={() => onChange("")}
        className={cn("absolute right-1 flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent", value === "" && "invisible")}
      >
        <Icon name="X" className="size-3.5" />
      </button>
    </label>
  );
}

const toggled = (set: Set<string>, key: string) => {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
};

function facts(view: SystemView, index: number | null): string | null {
  const machine = view.machine;
  if (machine === null) return null;
  const cores = index === null ? machine.cpu : (view.cpu[index] ?? machine.cpu);
  const used = index === null ? machine.memUsed : (view.memUsed[index] ?? machine.memUsed);
  // Zero means the memory read failed: no machine uses none.
  const ram = used > 0 ? ` · RAM ${number(used / GIB, 1)} из ${number(machine.memTotal / GIB, 0)} ГБ` : "";
  // The GPU has no history line: its figure belongs to the moment shown.
  const gpu = index === null && machine.gpu !== null ? ` · Видеокарта ${number(machine.gpu, 0)} %` : "";
  return `CPU ${number(cores, 2)} ${ofCores(machine.cores)}${gpu}${ram}`;
}

/** «Нагрузка» is the processes, or «Оптимизировать» in their place. */
function LoadTab() {
  const shown = useTabShown();
  const [optimizing, setOptimizing] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const open = () => setOptimizing(true);
    window.addEventListener(OPEN_EVENT, open);
    return () => window.removeEventListener(OPEN_EVENT, open);
  }, []);
  // The flag of the hint works once: the next visit starts with the processes.
  useEffect(() => {
    try {
      localStorage.removeItem(OPEN_KEY);
    } catch {
      // Nothing was stored then.
    }
  }, [optimizing]);
  return optimizing ? <OptimizePane shown={shown} onBack={() => setOptimizing(false)} /> : <Processes shown={shown} onOptimize={() => setOptimizing(true)} />;
}

function OptimizeButton({ shown, onClick }: { shown: boolean; onClick: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const { data } = useLoad(() => rpc.call("optimize_state"), shown);
  if (data === null || !data.available) return null;
  return (
    <Button size="sm" onClick={onClick}>
      <Icon name="Zap" className="size-4" />
      {data.on === null ? "Оптимизировать" : "Режим игры включён"}
    </Button>
  );
}

function Processes({ shown, onOptimize }: { shown: boolean; onOptimize: () => void }) {
  const [pinned, setPinned] = useState<number | null>(null);
  // The hovered moment by time: an index would slide to a later sample on each read.
  const [hoverAt, setHoverAt] = useState<number | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>({ by: "cpu", dir: -1 });
  const [auto, setAuto] = useState<string[]>([]);
  const search = useDebounced(query, 200);
  const input = useMemo(() => ({ at: pinned, open: [...new Set([...open, ...auto])].slice(0, 100), series: true }), [pinned, open, auto]);
  const { data, asked, error } = useSystemView(input, shown);
  const found = useMemo(() => (data === null ? null : findInTree(data.nodes, search)), [data, search]);
  const expandedKey = [...(found?.expanded ?? [])].join("\n");
  useEffect(() => setAuto(expandedKey === "" ? [] : expandedKey.split("\n")), [expandedKey]);
  // A held moment older than the window is gone: back to the present.
  useEffect(() => {
    if (pinned !== null && data !== null && asked === pinned && data.at !== pinned) setPinned(null);
  }, [data, asked, pinned]);
  const toggle = useMemo(() => (key: string) => setOpen((set) => toggled(set, key)), []);

  const hoverIndex = hoverAt === null || data === null ? -1 : data.samples.indexOf(hoverAt);
  const hover = hoverIndex < 0 ? null : hoverIndex;
  const onHover = useMemo(() => (index: number | null) => setHoverAt(index === null ? null : (data?.samples[index] ?? null)), [data]);
  const atIndex = data === null || data.at === null ? null : data.samples.indexOf(data.at);
  const mark = hover ?? (atIndex === null || atIndex < 0 ? null : atIndex);
  const markAt = mark === null ? undefined : data?.samples[mark];
  const label = (hover !== null || pinned !== null) && markAt !== undefined ? clock.format(markAt) : null;
  const pin = useMemo(
    () => (index: number) => {
      setHoverAt(null);
      setPinned(data?.samples[index] ?? null);
    },
    [data],
  );
  const peakAt = data === null || data.cpu.length < 2 ? null : (data.samples[data.cpu.indexOf(Math.max(...data.cpu))] ?? null);
  const peak = () => {
    setQuery("");
    setSort({ by: "cpu", dir: -1 });
    setHoverAt(null);
    setPinned(peakAt);
  };
  const spark = useMemo(() => ({ mark, preview: hover !== null, label, onHover, onPin: pin }), [mark, hover, label, onHover, pin]);

  const footer =
    data === null ? null : (
      <>
        <span>
          {pinned !== null && data.at !== null
            ? `Момент ${clock.format(data.at)}${data.memAt === null ? "" : ` · память замерена в ${clock.format(data.memAt)}`}`
            : `${data.at === null ? "" : `Обновлено ${clock.format(data.at)} · `}процессы раз в 5 с, память раз в ${Math.round(data.footprintMs / 1000)} с${data.background ? "" : " · история копится, пока карточка открыта"}`}
        </span>
        <span>100 % CPU — одно ядро</span>
      </>
    );

  return (
    <div
      className="flex flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (query !== "") setQuery("");
        else if (pinned !== null || hoverAt !== null) {
          setPinned(null);
          setHoverAt(null);
        } else return;
        event.stopPropagation();
      }}
    >
      <Section
        title="Нагрузка"
        note={data === null ? null : facts(data, hover)}
        actions={
          <>
            <SearchField value={query} onChange={setQuery} />
            <Button variant="ghost" size="sm" aria-pressed={pinned !== null && pinned === peakAt} disabled={peakAt === null} onClick={peak}>
              <Icon name="Activity" className="size-4" />
              Пик CPU
            </Button>
            <Button
              variant="outline"
              size="sm"
              aria-pressed={pinned !== null}
              disabled={data === null || data.at === null}
              onClick={() => {
                setHoverAt(null);
                setPinned(pinned === null ? (data?.at ?? null) : null);
              }}
            >
              <Icon name={pinned === null ? "Pause" : "Play"} className="size-4" />
              {pinned === null ? "Пауза" : "Сейчас"}
            </Button>
            <OptimizeButton shown={shown} onClick={onOptimize} />
          </>
        }
      >
        {error === null ? null : <Problem>Не удалось прочитать процессы: {error}</Problem>}
        {data?.error == null ? null : <Problem>Машина не ответила: {data.error}. Показан последний замер.</Problem>}
        {data === null && error === null ? <Placeholder>Читаю процессы…</Placeholder> : null}
        {data !== null && data.nodes.length > 0 ? (
          <ProcessList view={data} nodes={data.nodes} sort={sort} onSort={setSort} open={open} onToggle={toggle} found={found} spark={spark} footer={footer} />
        ) : null}
      </Section>
    </div>
  );
}

function MemoryBar({ machine }: { machine: NonNullable<SystemView["machine"]> }) {
  const apps = Math.max(0, machine.memUsed - (machine.memWired ?? 0) - (machine.memCompressed ?? 0));
  const cached = machine.memCached ?? 0;
  const parts = [
    { label: machine.memWired === null ? "Занято" : "Приложения", bytes: apps, color: "bg-blue-500" },
    ...(machine.memWired === null ? [] : [{ label: "Система", bytes: machine.memWired, color: "bg-orange-500" }]),
    ...(machine.memCompressed === null ? [] : [{ label: "Сжато", bytes: machine.memCompressed, color: "bg-violet-500" }]),
    { label: "Кэш файлов", bytes: cached, color: "bg-muted-foreground/40" },
    { label: "Свободно", bytes: Math.max(0, machine.memTotal - machine.memUsed - cached), color: "bg-transparent" },
  ];
  const total = parts.reduce((sum, part) => sum + part.bytes, 0) || 1;
  const pressure =
    machine.pressure === null
      ? null
      : { normal: ["норма", "bg-emerald-500"], warn: ["высокое", "bg-amber-500"], critical: ["критическое", "bg-red-500"] }[machine.pressure];
  return (
    <figure className="flex flex-col gap-2" aria-label="Память целиком">
      <div className="flex h-3 overflow-hidden rounded-full border border-border/60 bg-muted/40">
        {parts.map((part) => (
          <span
            key={part.label}
            title={`${part.label}: ${formatBytes(part.bytes)}`}
            style={{ width: `${(part.bytes / total) * 100}%` }}
            className={cn("h-full transition-[width]", motion, part.color)}
          />
        ))}
      </div>
      <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {parts.map((part) => (
          <span key={part.label} className="inline-flex items-center gap-1.5">
            <i className={cn("inline-block size-2 rounded-sm", part.color, part.label === "Свободно" && "border border-border")} />
            {part.label} · {formatBytes(part.bytes)}
          </span>
        ))}
        {pressure ? (
          <span className="inline-flex items-center gap-1.5">
            <i className={cn("inline-block size-2 rounded-full", pressure[1])} />
            Давление памяти: {pressure[0]}
          </span>
        ) : null}
      </figcaption>
    </figure>
  );
}

/** Tiles sized by memory; a tile with something inside opens it. */
function Treemap({ nodes, found, onOpen }: { nodes: SystemNode[]; found: Found | null; onOpen: (node: SystemNode) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = box.current;
    if (node === null) return;
    const measure = () => {
      // A hidden tab measures zero: keep the last size, or the tiles grow from nothing on return.
      if (node.offsetWidth === 0) return;
      setSize((was) => (was.width === node.offsetWidth && was.height === node.offsetHeight ? was : { width: node.offsetWidth, height: node.offsetHeight }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const tiles = useMemo(() => {
    const total = nodes.reduce((sum, node) => sum + Math.max(0, node.mem), 0);
    // Two significant digits decide the order: a few megabytes either way do not reshuffle the map.
    const rank = (bytes: number) => Number(bytes.toPrecision(2));
    const sorted = nodes.filter((node) => node.mem > 0).sort((a, b) => rank(b.mem) - rank(a.mem) || a.name.localeCompare(b.name, "ru"));
    const head = sorted.filter((node, index) => index < TILES && node.mem >= total * MIN_SHARE);
    const rest = sorted.slice(head.length);
    const restBytes = rest.reduce((sum, node) => sum + node.mem, 0);
    const items = [
      ...head.map((node) => ({ key: node.key, node, mem: node.mem, name: node.name })),
      ...(restBytes > 0 ? [{ key: "\0rest", node: null, mem: restBytes, name: `Остальные · ${rest.length}` }] : []),
    ].sort((a, b) => rank(b.mem) - rank(a.mem));
    const rects = squarify(items.map((item) => item.mem), size.width, size.height);
    return items.map((item, index) => ({ ...item, rect: rects[index]! }));
  }, [nodes, size]);
  return (
    <div ref={box} role="group" aria-label="Память по процессам" className="today-sys-map relative h-[300px] min-w-0 overflow-hidden rounded-xl">
      {tiles.map(({ key, node, mem, name, rect }) => {
        const roomy = rect.width >= 110 && rect.height >= 64;
        const named = !roomy && rect.width >= 56 && rect.height >= 30;
        const lettered = !roomy && !named && node !== null && rect.width >= 24 && rect.height >= 24;
        const dim = found !== null && node !== null && !found.shown.has(node.key);
        const style = { left: rect.x, top: rect.y, width: rect.width, height: rect.height };
        const inner = (
          <span
            className={cn(
              "flex size-full min-w-0 flex-col justify-between overflow-hidden rounded-[10px] border p-2 text-left transition-[opacity,background-color] sm:p-2.5",
              motion,
              // A neutral hairline: tinted borders out of the sRGB range paint coloured specks on the rounded corners.
              node === null ? "border-border/60 bg-muted/50" : cn("border-black/[0.06] dark:border-white/10", tone(node.name).tile),
              dim && "opacity-30",
            )}
          >
            {roomy ? (
              <>
                <span className="truncate text-[13px] font-semibold">{name}</span>
                <span className="truncate text-lg font-semibold tabular-nums leading-tight">{formatBytes(mem)}</span>
              </>
            ) : named ? (
              <>
                <span className="truncate text-[11px] font-semibold leading-4">{name}</span>
                {rect.height >= 48 ? <span className="truncate text-[11px] tabular-nums leading-4 text-muted-foreground">{formatBytes(mem)}</span> : null}
              </>
            ) : lettered ? (
              <span aria-hidden className="m-auto text-xs font-semibold text-muted-foreground">
                {initialOf(name)}
              </span>
            ) : null}
          </span>
        );
        const title = `${name}: ${formatBytes(mem)}${node === null ? "" : ` · CPU ${percent(node.cpu)}`}`;
        const placed = cn("absolute p-[2px] transition-[left,top,width,height]", motion);
        return node !== null && node.children.length > 0 ? (
          <button key={key} type="button" title={title} aria-label={`${title}. Открыть`} style={style} className={cn(placed, "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xl")} onClick={() => onOpen(node)}>
            {inner}
          </button>
        ) : (
          <div key={key} title={title} style={style} className={placed}>
            {inner}
          </div>
        );
      })}
    </div>
  );
}

function MemoryTab() {
  const shown = useTabShown();
  const [path, setPath] = useState<string[]>([]);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>({ by: "mem", dir: -1 });
  const search = useDebounced(query, 200);
  const input = useMemo(() => ({ at: null, open: [], series: false }), []);
  const { data, error } = useSystemView(input, shown);
  const toggle = useMemo(() => (key: string) => setOpen((set) => toggled(set, key)), []);

  // The trail of opened tiles, cut where a process has gone.
  const trail: SystemNode[] = [];
  let level = data?.nodes ?? [];
  for (const key of path) {
    const next = level.find((node) => node.key === key);
    if (next === undefined || next.children.length === 0) break;
    trail.push(next);
    level = next.children;
  }
  const found = useMemo(() => findInTree(level, search), [level, search]);
  const go = (depth: number) => setPath(path.slice(0, depth));
  // The opened tile unmounts with its level: focus moves to the crumb of the new level.
  const crumbs = useRef<HTMLElement>(null);
  const drilled = useRef(false);
  useLayoutEffect(() => {
    if (!drilled.current) return;
    drilled.current = false;
    crumbs.current?.querySelector<HTMLButtonElement>("button[aria-current]")?.focus();
  }, [path]);
  const crumb = (current: boolean) =>
    cn(
      "rounded-md px-1.5 py-1 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      current ? "cursor-default text-foreground" : "text-blue-600 hover:bg-accent/50 dark:text-blue-400",
    );

  return (
    <Section
      title="Память"
      note={data?.machine && data.machine.memUsed > 0 ? `Занято ${number(data.machine.memUsed / GIB, 1)} из ${number(data.machine.memTotal / GIB, 0)} ГБ${data.machine.swapUsed ? ` · своп ${formatBytes(data.machine.swapUsed)}` : ""}` : null}
      actions={<SearchField value={query} onChange={setQuery} />}
    >
      {error === null ? null : <Problem>Не удалось прочитать память: {error}</Problem>}
      {data?.error == null ? null : <Problem>Машина не ответила: {data.error}. Показан последний замер.</Problem>}
      {data === null && error === null ? <Placeholder>Читаю память…</Placeholder> : null}
      {data?.machine && data.machine.memUsed > 0 ? <MemoryBar machine={data.machine} /> : null}
      {data?.machine && data.machine.memUsed === 0 ? <Problem>Машина не сказала, сколько памяти занято. Процессы ниже замерены.</Problem> : null}
      {data !== null && data.nodes.length > 0 ? (
        <div className="today-sys-split grid items-start gap-6">
          <div className="flex min-w-0 flex-col gap-2">
            <nav ref={crumbs} aria-label="Где на карте" className="flex min-h-8 flex-wrap items-center gap-1 text-[13px]">
              <button type="button" aria-current={trail.length === 0 ? "location" : undefined} onClick={() => go(0)} className={crumb(trail.length === 0)}>
                Все процессы
              </button>
              {trail.map((node, index) => (
                <span key={node.key} className="inline-flex items-center gap-1">
                  <Icon name="ChevronRight" className="size-3.5 text-muted-foreground" />
                  <button type="button" aria-current={index === trail.length - 1 ? "location" : undefined} onClick={() => go(index + 1)} className={cn("max-w-48 truncate", crumb(index === trail.length - 1))}>
                    {node.name}
                  </button>
                </span>
              ))}
            </nav>
            <Treemap
              nodes={level}
              found={found}
              onOpen={(node) => {
                drilled.current = true;
                setPath([...trail.map((item) => item.key), node.key]);
              }}
            />
            <p className="text-xs text-muted-foreground">Чем больше плитка, тем больше памяти. Нажмите на плитку, чтобы заглянуть внутрь.</p>
          </div>
          <ProcessList
            view={data}
            nodes={level}
            sort={sort}
            onSort={setSort}
            open={open}
            onToggle={toggle}
            found={found}
            spark={null}
            footer={
              <>
                <span>{data.memAt === null ? "Резидентная память процессов" : `Память замерена в ${clock.format(data.memAt)}, раз в ${Math.round(data.footprintMs / 1000)} с`}</span>
                <span>Как в Мониторе системы</span>
              </>
            }
          />
        </div>
      ) : null}
    </Section>
  );
}

/** The card: «Нагрузка», «Память» and «Диск» as tabs of one card. */
export function SystemSection() {
  return (
    <TabbedSection
      id="system"
      title="Система"
      panelClassName="lg:min-h-60"
      tabs={[
        { title: "Нагрузка", content: <LoadTab /> },
        { title: "Память", content: <MemoryTab /> },
        { title: "Диск", content: <DiskCard /> },
      ]}
    />
  );
}
