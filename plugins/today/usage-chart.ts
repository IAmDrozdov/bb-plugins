// The token chart: days as columns stacked by project; a click flips one column over and grows its threads into bars.
// Drawn imperatively because every frame is an SVG rewrite.

export interface ChartSession {
  id: string;
  tokens: number;
  pct: number | null;
  /** Sessions behind it, child threads included. */
  count: number;
}
export interface ChartDay {
  day: string;
  tokens: number;
  pct: number | null;
  sessions: ChartSession[];
}
export interface ChartEntity {
  name: string;
  short: string;
  /** The app the session opens in; empty when it opens nowhere. */
  app: string;
  /** An id from the input's `projects`. */
  project: string;
}
export interface ChartInput {
  /** Provider, or all of them, and range; a new key returns the chart to the overview. */
  key: string;
  days: ChartDay[];
  entities: Map<string, ChartEntity>;
  /** In color order. */
  projects: { id: string; name: string }[];
  today: string;
  /** A later window exists, so the range can move forward. */
  canForward: boolean;
}
export interface ChartHandlers {
  onOpen(entityId: string): void;
  onShift(delta: number): void;
  onMetric(tokens: boolean): void;
}
export interface UsageChart {
  update(input: ChartInput, tokens: boolean): void;
  /** Opens the sessions of a YYYY-MM-DD day in the shown range. */
  open(day: string): void;
  destroy(): void;
}

/** The id of the merged bar for the sessions past the first eleven of a day. */
export const REST = "__rest";
const MAX_BARS = 12;
// The biggest projects of the days shown get the slots, see `assignSlots`. The order keeps neighbours apart for color-blind
// readers too. Literal classes so Tailwind emits them.
const FILLS = [
  "fill-blue-500",
  "fill-orange-500",
  "fill-emerald-500",
  "fill-violet-500",
  "fill-amber-500",
  "fill-pink-500",
  "fill-cyan-500",
  "fill-rose-700",
  "fill-lime-500",
  "fill-fuchsia-700",
];
const SWATCHES = [
  "bg-blue-500",
  "bg-orange-500",
  "bg-emerald-500",
  "bg-violet-500",
  "bg-amber-500",
  "bg-pink-500",
  "bg-cyan-500",
  "bg-rose-700",
  "bg-lime-500",
  "bg-fuchsia-700",
];
/** The pale tint of projects past the palette and of the merged bar. */
const OTHER_FILL = "ut-rest";
const OTHER_SWATCH = "ut-rest";
/**
 * Gives the first projects a palette slot each. One that had a slot in `before` keeps it, so a project's color
 * survives a step to other days; `before` is updated.
 */
export function assignSlots(projects: { id: string }[], before: Map<string, number>): Map<string, number> {
  const slots = new Map<string, number>();
  const taken = new Set<number>();
  const named = projects.slice(0, FILLS.length);
  for (const { id } of named) {
    const slot = before.get(id);
    if (slot === undefined || taken.has(slot)) continue;
    slots.set(id, slot);
    taken.add(slot);
  }
  for (const { id } of named) {
    if (slots.has(id)) continue;
    const free = FILLS.findIndex((_, slot) => !taken.has(slot));
    slots.set(id, free);
    taken.add(free);
  }
  for (const [id, slot] of slots) before.set(id, slot);
  return slots;
}
/** Projects a day's tooltip names. */
const TIP_ROWS = 8;
const PACE = 100 / 7;

interface Piece {
  id: string;
  tokens: number;
  pct: number | null;
  /** Sessions merged into the REST bar. */
  merged?: Piece[];
  count: number;
  project: string;
  /** Palette index; none past the palette. */
  color?: number;
}
/** A project's part of a day. */
interface Block {
  project: string;
  tokens: number;
  pct: number | null;
  color?: number;
}
interface Day {
  date: Date;
  pieces: Piece[];
  blocks: Block[];
}
interface Slice {
  offset: number;
  size: number;
  color?: number;
}

const icon = (path: string, size = 16) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const LEFT = icon('<path d="m15 6-6 6 6 6"/>');
const RIGHT = icon('<path d="m9 6 6 6-6 6"/>');
const SWAP = icon('<path d="M3 8h17l-4-4M21 16H4l4 4"/>', 14);
const escape = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const fromDay = (iso: string) => new Date(`${iso}T12:00:00`);
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
function smooth(x: number, start = 0, end = 1) {
  const t = clamp((x - start) / (end - start));
  return t * t * (3 - 2 * t);
}
/** A round axis top: four ticks of a round step (1 to 7.5) times a power of ten. */
function axisMax(peak: number): number {
  const raw = Math.max(peak, 1e-6) / 4;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 10].map((k) => k * power).find((candidate) => candidate >= raw) ?? 10 * power;
  return step * 4;
}

const shortDate = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long" });
const dayOnly = new Intl.DateTimeFormat("ru", { day: "numeric" });
const weekday = new Intl.DateTimeFormat("ru", { weekday: "short" });
const decimal = (v: number) => v.toLocaleString("ru", { maximumFractionDigits: 1 });
/** Millions of tokens as a short label. */
const tokenLabel = (millions: number) =>
  millions >= 1000
    ? `${decimal(millions / 1000)}B`
    : millions >= 1
      ? `${decimal(millions)}M`
      : `${Math.round(millions * 1000).toLocaleString("ru")}K`;
const exactTokens = (tokens: number) => `${Math.round(tokens).toLocaleString("ru")} токенов`;
const sessionCount = (n: number) => {
  const tens = n % 100, ones = n % 10;
  const word = tens >= 11 && tens <= 14 ? "сессий" : ones === 1 ? "сессия" : ones >= 2 && ones <= 4 ? "сессии" : "сессий";
  return `${n} ${word}`;
};

const CSS = `
.ut { display:flex; flex-direction:column; min-width:0; height:460px; font-variant-numeric:tabular-nums; font-size:14px; line-height:1.35 }
.ut button { font:inherit; color:inherit; cursor:pointer; padding:0; margin:0; border:0; background:none; border-radius:8px; display:inline-flex; align-items:center; justify-content:center; gap:5px }
.ut button:disabled { opacity:.28; cursor:default }
.ut button:focus-visible { outline:2px solid currentColor; outline-offset:2px }
.ut button:enabled:hover { background:color-mix(in srgb,currentColor 6%,transparent) }
.ut [hidden] { display:none !important }
.ut svg { flex-shrink:0; display:block }
.ut-bar { display:flex; align-items:center; gap:10px; min-height:30px; font-size:13px }
.ut-nav { display:flex; align-items:center; gap:6px }
.ut-nav .ut-step { width:27px; height:27px; border:1px solid color-mix(in srgb,currentColor 12%,transparent) }
.ut-date { text-align:center; min-width:96px; font-weight:550 }
.ut-back { padding:5px 7px 5px 2px; font-weight:500; gap:1px }
.ut-pace { display:flex; align-items:center; gap:6px; font-size:12px }
.ut-pace::before { content:""; width:21px; border-top:1.5px dashed color-mix(in srgb,currentColor 55%,transparent) }
.ut-summary { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:12px }
.ut-options { display:flex; gap:8px; margin-left:auto }
.ut-pill { white-space:nowrap; font-size:12px; font-weight:500; padding:0 9px !important; height:28px; border:1px solid color-mix(in srgb,currentColor 12%,transparent) !important }
.ut-plot { position:relative; flex:1; margin:24px 0 46px 44px; isolation:isolate }
.ut-plot > .ut-layer { position:absolute; inset:0 }
.ut-moving { transform-origin:center bottom }
.ut-marks { overflow:visible; width:100%; height:100%; pointer-events:none }
.ut-tick, .ut-paceline { position:absolute; width:100%; height:0; border-top:1px solid color-mix(in srgb,currentColor 9%,transparent) }
.ut-tick:first-child { border-color:color-mix(in srgb,currentColor 22%,transparent) }
.ut-tick span { position:absolute; right:calc(100% + 10px); transform:translateY(-55%); font-size:11px; white-space:nowrap }
.ut-tick:not(:first-child) span { opacity:var(--tick-opacity,1) }
.ut-paceline { border-top:1.5px dashed color-mix(in srgb,currentColor 45%,transparent) }
.ut-labels { display:flex; pointer-events:none; text-align:center; font-size:12px }
.ut-labels > div { flex:1 1 0; min-width:0; position:relative; top:calc(100% + 9px); height:34px }
.ut-dates b { font-weight:500; display:block }
.ut-dates small { font-size:10px; display:block; margin-top:1px }
.ut-dates .ut-today b, .ut-dates .ut-today small { font-weight:650 }
.ut-sessions span { display:block; padding:0 3px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ut-sessions small { display:block; margin-top:1px; font-size:10px; white-space:nowrap }
.ut-sessions .ut-hl span { text-decoration:underline; text-underline-offset:2px }
.ut-sessions b { position:absolute; left:50%; transform:translateX(-50%); font-size:12px; font-weight:600; white-space:nowrap }
.ut-targets { display:flex; bottom:-41px !important }
.ut-targets button { flex:1; min-width:0; border-radius:5px; outline-offset:0; touch-action:manipulation }
.ut-key { padding-top:12px; border-top:1px solid color-mix(in srgb,currentColor 10%,transparent); display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); grid-auto-rows:16px; gap:8px 16px; font-size:12px; line-height:16px }
.ut-key div { display:flex; align-items:center; gap:6px; min-width:0 }
.ut-key i { width:9px; height:9px; border-radius:3px; flex:none }
.ut-key span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.ut-tip { position:absolute; pointer-events:none; z-index:4; padding:10px 12px; border-radius:11px; font-size:12px; max-width:min(280px,98%) }
.ut-tip strong { display:block; line-height:1.3; font-weight:600 }
.ut-tip span { display:block; margin-top:3px }
.ut-tip .ut-row { display:flex; align-items:center }
.ut-tip .ut-row b { margin-left:auto; padding-left:14px; font-weight:500 }
.ut-tip .ut-row.ut-on { font-weight:650 }
.ut-tip .ut-go { margin-top:7px; font-weight:550 }
.ut-list { display:none }
.ut-rest { --rest:color-mix(in oklab,var(--color-blue-500,#3b82f6) 32%,var(--background,Canvas)); fill:var(--rest); background:var(--rest) }
.ut-tip i { display:inline-block; flex:none; margin-right:5px; width:9px; height:9px; border-radius:3px }
`;
let cssInjected = false;
function injectCss() {
  if (cssInjected || typeof document === "undefined") return;
  cssInjected = true;
  const style = document.createElement("style");
  style.dataset.dashboardUsage = "";
  style.textContent = CSS;
  document.head.append(style);
}

export function createUsageChart(root: HTMLElement, handlers: ChartHandlers): UsageChart {
  injectCss();
  root.classList.add("ut", "text-foreground");
  root.innerHTML = `
    <div class="ut-bar">
      <div class="ut-nav">
        <button type="button" class="ut-step" data-r="earlier" aria-label="Раньше">${LEFT}</button>
        <span class="text-muted-foreground" data-r="range"></span>
        <button type="button" class="ut-step" data-r="later" aria-label="Позже">${RIGHT}</button>
        <button type="button" class="ut-back text-blue-500" data-r="back" hidden>${LEFT}Все дни</button>
        <span class="ut-nav" data-r="daynav" hidden>
          <button type="button" class="ut-step" data-r="prev" aria-label="Предыдущий день">${LEFT}</button>
          <span class="ut-date" data-r="date"></span>
          <button type="button" class="ut-step" data-r="next" aria-label="Следующий день">${RIGHT}</button>
        </span>
      </div>
      <div class="ut-pace text-muted-foreground" data-r="pacekey">Ровный темп · 14,3% в день</div>
      <div class="ut-summary text-muted-foreground" data-r="summary" aria-live="polite" hidden></div>
      <div class="ut-options">
        <button type="button" class="ut-pill" data-r="zoom" hidden></button>
        <button type="button" class="ut-pill" data-r="metric"></button>
      </div>
    </div>
    <div class="ut-plot" data-r="plot">
      <div class="ut-layer" data-r="grid" aria-hidden="true"></div>
      <div class="ut-paceline" data-r="pace"></div>
      <svg class="ut-layer ut-marks" data-r="marks" aria-hidden="true"></svg>
      <div class="ut-layer ut-labels ut-dates text-muted-foreground" data-r="dates" aria-hidden="true"></div>
      <div class="ut-layer ut-labels ut-sessions text-muted-foreground" data-r="sessions" aria-hidden="true"></div>
      <div class="ut-layer ut-targets" data-r="targets" role="group" aria-label="Дни"></div>
      <div class="ut-tip border border-border bg-popover text-popover-foreground shadow-md" data-r="tip" role="status" hidden></div>
    </div>
    <div class="ut-key text-muted-foreground" data-r="key"></div>
    <div class="ut-list" data-r="list" hidden></div>`;
  const $ = (name: string) => root.querySelector(`[data-r="${name}"]`) as HTMLElement;
  const plot = $("plot"), marks = $("marks"), targets = $("targets"), tip = $("tip");
  const motion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : { matches: true };

  let days: Day[] = [];
  let entities = new Map<string, ChartEntity>();
  const appOf = (id: string) => (id === REST ? "" : (entities.get(id)?.app ?? ""));
  let projects: ChartInput["projects"] = [];
  let rank = new Map<string, number>();
  let slots = new Map<string, number>();
  const slotsBefore = new Map<string, number>();
  let shownKey = "";
  let today = "";
  let canForward = false;
  let tokens = true;
  let pctAvailable = false;
  let zoom = true;
  let selected = 0;
  let limit = 1;
  let dayLimits: number[] = [];
  let width = 0, height = 0, pitch = 0, barWidth = 0;
  let columns: { x: number; h: number; blocks: (Slice & { project: string })[]; pieces: (Slice & { value: number })[] }[] = [];
  let progress = 0, direction = 0, frame = 0;
  let mode = "", currentDay = -1, tickKey = "";

  const value = (piece: { tokens: number; pct: number | null }) => (tokens ? piece.tokens / 1e6 : (piece.pct ?? 0));
  const dayValue = (day: Day) => day.pieces.reduce((sum, piece) => sum + value(piece), 0);
  const fill = (color?: number) => FILLS[color ?? -1] ?? OTHER_FILL;
  const swatch = (color?: number) => SWATCHES[color ?? -1] ?? OTHER_SWATCH;
  const nameOf = (piece: Piece) =>
    piece.id === REST ? `Ещё ${sessionCount(piece.merged?.length ?? 0)}` : (entities.get(piece.id)?.name ?? "Сессия");
  const shortOf = (piece: Piece) =>
    piece.id === REST ? `Ещё ${piece.merged?.length ?? 0}` : (entities.get(piece.id)?.short ?? "Сессия");
  const projectName = (id: string) => projects[rank.get(id) ?? -1]?.name ?? "Прочее";
  const label = (v: number) => (tokens ? tokenLabel(v) : `${decimal(v)}%`);
  const both = (piece: { tokens: number; pct: number | null }) =>
    exactTokens(piece.tokens) + (piece.pct === null ? "" : ` · ≈${decimal(piece.pct)}% недели`);
  /** A thread's bar holds its child threads too. */
  const family = (piece: { count: number }) => (piece.count > 1 ? `${sessionCount(piece.count)} вместе с дочерними` : "");
  const dateOf = (i: number) => shortDate.format((days[i] as Day).date);
  const scale = () => (zoom && days[selected]?.pieces.length ? (dayLimits[selected] ?? limit) : limit);

  function prepare(input: ChartInput) {
    entities = input.entities;
    today = input.today;
    canForward = input.canForward;
    pctAvailable = input.days.every((day) => day.tokens === 0 || day.pct !== null) && input.days.some((d) => d.pct !== null);
    if (!pctAvailable) tokens = true;
    projects = input.projects;
    rank = new Map(projects.map((project, i) => [project.id, i]));
    slots = assignSlots(projects, slotsBefore);
    const order = (a: { project: string }, b: { project: string }) => (rank.get(a.project) ?? Infinity) - (rank.get(b.project) ?? Infinity);
    days = input.days.map((day) => {
      const sorted: Piece[] = day.sessions
        .map((session) => {
          const project = entities.get(session.id)?.project ?? "";
          return { ...session, project, color: slots.get(project) };
        })
        .sort((a, b) => b.tokens - a.tokens);
      const byProject = new Map<string, Block>();
      for (const { project, color, tokens: own, pct } of sorted) {
        const block = byProject.get(project) ?? { project, color, tokens: 0, pct: day.pct === null ? null : 0 };
        block.tokens += own;
        if (block.pct !== null) block.pct += pct ?? 0;
        byProject.set(project, block);
      }
      // Bottom to top in the column is left to right among the bars: by project, the merged bar last.
      const shown = sorted.length > MAX_BARS ? sorted.slice(0, MAX_BARS - 1) : sorted;
      const rest = sorted.slice(shown.length);
      const pieces = [...shown].sort((a, b) => order(a, b) || b.tokens - a.tokens);
      if (rest.length > 0)
        pieces.push({
          id: REST,
          tokens: rest.reduce((sum, s) => sum + s.tokens, 0),
          pct: day.pct === null ? null : rest.reduce((sum, s) => sum + (s.pct ?? 0), 0),
          count: rest.reduce((sum, s) => sum + s.count, 0),
          project: REST,
          merged: rest,
        });
      return { date: fromDay(day.day), pieces, blocks: [...byProject.values()].sort(order) };
    });
    if (selected >= days.length) selected = days.length - 1;
  }

  function measure() {
    const peak = Math.max(tokens ? 0 : PACE, ...days.map(dayValue));
    limit = axisMax(peak);
    // Headroom over the highest session leaves room for its label.
    dayLimits = days.map((day) => axisMax(1.07 * Math.max(1e-6, ...day.pieces.map(value))));
    ($("pace") as HTMLElement).style.bottom = `${(100 * PACE) / limit}%`;
  }

  function updateTicks() {
    // The ticks change while the pieces lie flat on the axis, before they grow.
    const opacity = scale() === limit ? 1 : smooth(Math.abs(progress - 0.6), 0, 0.09);
    $("grid").style.setProperty("--tick-opacity", String(opacity));
    const unit = (progress > 0.6 ? scale() : limit) / 4;
    const key = `${unit}${tokens}`;
    if (tickKey === key) return;
    tickKey = key;
    for (const [i, tick] of Array.from($("grid").children).entries())
      (tick.firstChild as HTMLElement).textContent = i === 0 ? "0" : label(i * unit);
  }

  function updateLabels() {
    const day = days[selected];
    if (day === undefined) return;
    $("sessions").innerHTML = day.pieces
      .map((piece) => {
        const app = appOf(piece.id) ? `${escape(appOf(piece.id))} ↗` : "";
        return `<div><span class="text-foreground">${escape(shortOf(piece))}</span><small class="text-blue-500">${app}</small><b class="text-foreground" style="bottom:${45 + (value(piece) / scale()) * height}px">${label(value(piece))}</b></div>`;
      })
      .join("");
    const total = dayValue(day);
    $("summary").innerHTML = `<b class="text-foreground">${tokens ? `${decimal(total)} млн` : `≈${label(total)}`}</b> · ${sessionCount(countOf(day))}`;
    if (!day.pieces.length) $("summary").textContent = "За этот день сессий нет.";
    $("metric").innerHTML = (tokens ? "Токены" : "% лимита") + SWAP;
    $("metric").title = tokens ? "Показать долю недельного лимита" : "Показать токены";
    $("metric").hidden = !pctAvailable;
    $("zoom").innerHTML =
      icon(`<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6M7 10h6${zoom ? "" : "M10 7v6"}"/>`, 15) +
      `<span>${zoom ? "Общая шкала" : "Крупнее"}</span>`;
    $("zoom").title = zoom ? "Вернуть общую шкалу" : "Подогнать шкалу под сессии";
    $("zoom").setAttribute("aria-pressed", String(zoom));
    $("date").textContent = dateOf(selected);
    ($("prev") as HTMLButtonElement).disabled = selected === 0;
    ($("next") as HTMLButtonElement).disabled = selected === days.length - 1;
    ($("later") as HTMLButtonElement).disabled = !canForward;
    $("pacekey").hidden = tokens || mode === "day";
    if (days.length) $("range").textContent = `${dateOf(0)} – ${dateOf(days.length - 1)}`;
  }

  function barPath(x: number, y: number, w: number, h: number, r: number) {
    const l = x - w / 2, t = y - h;
    r = Math.max(0, Math.min(w / 2, h, r));
    return `M${l} ${y}V${t + r}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}V${y}Z`;
  }

  // Reuse one path per piece across frames. Only the end face is specific to the flip.
  const paths: SVGPathElement[] = [];
  function paintPath(index: number, d: string, cls: string, filter = "") {
    let path = paths[index];
    if (!path) {
      path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      marks.querySelector('[data-r="moving"]')!.append(path);
      paths.push(path);
    }
    if (path.getAttribute("d") !== d) path.setAttribute("d", d);
    if (path.getAttribute("class") !== cls) path.setAttribute("class", cls);
    if (path.style.filter !== filter) path.style.filter = filter;
  }

  /** Lays parts on top of each other to the height `h`, a gap between two projects. */
  function stack<T extends { project: string; tokens: number; pct: number | null; color?: number }>(parts: T[], h: number) {
    const total = parts.reduce((sum, part) => sum + value(part), 0);
    const breaks = parts.filter((part, j) => j > 0 && part.project !== parts[j - 1]!.project).length;
    const gap = Math.min(1.6, (h * 0.1) / (breaks + 1));
    let offset = 0;
    return parts.map((part, j) => {
      if (j > 0 && part.project !== parts[j - 1]!.project) offset += gap;
      const size = total ? ((h - gap * breaks) * value(part)) / total : 0;
      const slice = { project: part.project, value: value(part), offset, size, color: part.color };
      offset += size;
      return slice;
    });
  }

  function layout() {
    width = plot.clientWidth;
    height = plot.clientHeight;
    if (!days.length || !width || !height) return;
    measure();
    pitch = width / days.length;
    barWidth = Math.min(64, pitch * 0.5);
    columns = days.map((day, i) => {
      const h = (height * dayValue(day)) / limit;
      return { x: pitch * (i + 0.5), h, blocks: stack(day.blocks, h), pieces: stack(day.pieces, h) };
    });
    $("dates").innerHTML = days
      .map(
        (day) =>
          `<div class="${localKey(day.date) === today ? "ut-today text-blue-500" : ""}"><b class="${localKey(day.date) === today ? "" : "text-foreground"}">${dayOnly.format(day.date)}</b><small>${weekday.format(day.date)}</small></div>`,
      )
      .join("");
    renderKey();
    paths.length = 0;
    marks.innerHTML =
      '<g data-r="overview">' +
      columns
        .map(
          ({ x, blocks }) =>
            `<g>${blocks
              .map(({ color, size, offset }, j) => `<path class="${fill(color)}" d="${barPath(x, height - offset, barWidth, size, j === blocks.length - 1 ? 4 : 0)}"/>`)
              .join("")}</g>`,
        )
        .join("") +
      '</g><g class="ut-moving" data-r="moving"></g>';
    tickKey = "";
    $("grid").innerHTML = Array.from(
      { length: 5 },
      (_, i) => `<div class="ut-tick" style="bottom:${i * 25}%"><span class="text-muted-foreground"></span></div>`,
    ).join("");
    mode = "";
    updateLabels();
    draw(progress);
  }

  // Rotation about X by 180°. Depth and an end face keep the column visible at 90°.
  const turnEnd = 0.32;
  const lift = (h: number) => Math.min(30, (height - h) * 0.45 + 4);
  // The column turns as it stood, by project; its threads part only after the turn.
  function flip({ x, h, blocks }: (typeof columns)[number], t: number) {
    const angle = Math.PI * smooth(t);
    const sin = Math.sin(angle), cos = Math.cos(angle);
    const cy = height - h / 2 - lift(h) * smooth(t, 0, 0.8) - 6 * sin;
    const depth = Math.min(8, barWidth * 0.26) * sin;
    const project = (y: number, z: number): [number, number] => {
      const k = 1 / (1 - (y * sin + z * cos) / 460);
      return [cy + (y * cos - z * sin) * k, (barWidth * k) / 2];
    };
    const face = ([a, aw]: [number, number], [b, bw]: [number, number]) =>
      `M${x - aw} ${a}h${2 * aw}L${x + bw} ${b}h${-2 * bw}Z`;
    const z = cos > 0 ? depth : -depth;
    blocks.forEach(({ offset, size, color }, k) =>
      paintPath(k, face(project(h / 2 - offset, z), project(h / 2 - offset - size, z)), fill(color)));
    const first = blocks[0];
    if (first) paintPath(blocks.length, face(project(h / 2, depth), project(h / 2, -depth)),
      fill(first.color), `brightness(${1 - 0.22 * sin})`);
    return blocks.length + (first ? 1 : 0);
  }

  function spread({ x, h, pieces }: (typeof columns)[number], p: number) {
    const step = width / Math.max(1, pieces.length);
    const endWidth = Math.min(step * 0.6, pitch * 1.35);
    const space = smooth(p, turnEnd, 0.495);
    const slide = smooth(p, 0.37, 0.7);
    const fall = smooth(p, 0.44, 0.715);
    const gap = Math.min(7, (height - h + 5) / pieces.length, (2 * lift(h)) / pieces.length);
    pieces.forEach(({ color, value: v, offset, size }, k) => {
      const target = step * (k + 0.5);
      const startY = height - h - lift(h) + offset + size / 2;
      const fromY = startY + space * gap * (k - (pieces.length - 1) / 2);
      const center = mix(x, target, slide);
      const w = mix(barWidth, endWidth, smooth(p, 0.45, 0.72));
      const finalH = (height * v) / scale();
      const seedH = Math.min(5, finalH * 0.22);
      const flatH = mix(size, seedH, fall);
      const y = mix(fromY, height - seedH / 2, fall) + flatH / 2;
      const delay = (0.067 * k) / Math.max(1, pieces.length - 1);
      const growth = clamp((p - 0.7 - delay) / 0.233);
      const rise = 1 - Math.pow(1 - growth, 3);
      const sizeY = mix(flatH, finalH, rise);
      paintPath(k, barPath(center, y, w, sizeY, Math.min(5 * space, sizeY / 2)), fill(color));
    });
    return pieces.length;
  }

  // Compact bars use numbers instead of overlapping labels. The list also exposes
  // the details normally shown on hover, including sessions in the final stack.
  function renderList(day: Day) {
    const list = $("list");
    const action = (session: Piece) => {
      const button = document.createElement("button");
      button.type = "button";
      button.onclick = () => handlers.onOpen(session.id);
      return button;
    };
    const describe = (element: HTMLElement, session: Piece) => {
      const title = document.createElement("span");
      const app = entities.get(session.id)?.app;
      title.textContent = nameOf(session) + (app ? " · " + app + " ↗" : "");
      const info = document.createElement("small");
      info.className = "text-muted-foreground";
      info.textContent = [session.merged ? "" : projectName(session.project), both(session), family(session)].filter(Boolean).join(" · ");
      element.append(title, info);
    };
    const rows = day.pieces.map((piece, i) => {
      const row = document.createElement(piece.merged ? "details" : "div");
      const head = piece.merged ? document.createElement("summary") : action(piece);
      const number = document.createElement("span");
      number.className = "ut-index";
      number.textContent = String(i + 1);
      const dot = document.createElement("i");
      dot.className = swatch(piece.color);
      number.prepend(dot);
      head.append(number);
      describe(head, piece);
      row.append(head);
      for (const session of piece.merged ?? []) {
        const button = action(session);
        describe(button, session);
        row.append(button);
      }
      return row;
    });
    list.replaceChildren(...rows);
  }

  function refreshView(nextMode: string) {
    if (mode === nextMode && selected === currentDay) return;
    const day = nextMode === "day", moving = nextMode === "moving";
    const current = days[selected] as Day;
    const active = document.activeElement;
    const transfer = targets.contains(active) || $("back").contains(active) || $("daynav").contains(active);
    hideTip();
    mode = nextMode;
    currentDay = selected;
    for (const name of ["range", "earlier", "later"]) $(name).hidden = day || moving;
    $("back").hidden = !day && !moving;
    $("daynav").hidden = !day && !moving;
    $("daynav").inert = moving;
    $("pacekey").hidden = tokens || day || moving;
    $("zoom").hidden = !day || !current.pieces.length;
    $("summary").hidden = !day;
    targets.hidden = moving;
    $("list").hidden = !day;
    if (day) renderList(current);
    targets.setAttribute("aria-label", day ? `Сессии за ${dateOf(selected)}` : "Дни");
    targets.innerHTML = moving
      ? ""
      : day
        ? current.pieces
            .map(
              (piece, k) =>
                `<button type="button" data-index="${k}" aria-label="${escape(nameOf(piece))}, ${escape(both(piece))}${appOf(piece.id) ? ` · Открыть в ${escape(appOf(piece.id))}` : ""}"></button>`,
            )
            .join("")
        : days
            .map((item, i) => `<button type="button" data-index="${i}" aria-label="${dateOf(i)}, ${escape(both(totalOf(item)))}, раскрыть сессии"></button>`)
            .join("");
    if (transfer) ((day || moving ? $("back") : targets.children[selected]) as HTMLElement | undefined)?.focus({ preventScroll: true });
  }

  const countOf = (day: Day) => day.pieces.reduce((n, piece) => n + piece.count, 0);
  function totalOf(day: Day) {
    const pct = day.pieces.length > 0 && day.pieces.every((piece) => piece.pct !== null) ? day.pieces.reduce((s, p) => s + (p.pct ?? 0), 0) : null;
    return { tokens: day.pieces.reduce((s, p) => s + p.tokens, 0), pct };
  }

  function draw(p: number) {
    progress = p;
    if (!columns.length) return;
    updateTicks();
    refreshView(p === 0 ? "days" : p === 1 ? "day" : "moving");
    const fade = 1 - smooth(p, 0, 0.225);
    const stack = columns[selected];
    const all = marks.querySelector('[data-r="overview"]') as SVGGElement | null;
    if (all === null || stack === undefined) return;
    all.style.opacity = String(fade);
    all.setAttribute("transform", `translate(0 ${height * (1 - fade) * 0.25}) scale(1 ${0.75 + 0.25 * fade})`);
    for (let k = 0; k < days.length; k++)
      (all.children[k] as SVGGElement).style.visibility = p > 0 && k === selected ? "hidden" : "visible";
    $("dates").style.opacity = String(fade);
    $("daynav").style.opacity = String(smooth(p, 0.14, 0.42));
    $("pace").style.opacity = String(tokens ? 0 : fade);
    $("pacekey").style.opacity = String(fade);
    const used = p === 0 ? 0 : p < turnEnd ? flip(stack, p / turnEnd) : spread(stack, p);
    while (paths.length > used) paths.pop()!.remove();
    $("sessions").style.opacity = String(smooth(p, 0.72, 0.95));
  }

  function stop() {
    cancelAnimationFrame(frame);
    direction = 0;
  }
  function run(dir: number) {
    stop();
    hideTip();
    direction = dir;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.max(0, now - last);
      last = now;
      const next = clamp(progress + (direction * dt) / (dir === 1 ? 1080 : 820));
      draw(motion.matches ? (dir === 1 ? 1 : 0) : next);
      if (progress === (dir === 1 ? 1 : 0)) stop();
      else frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }
  function choose(i: number) {
    if (!days[i]) return;
    selected = i;
    updateLabels();
    run(1);
  }
  function back() {
    if (progress || direction) run(-1);
  }
  function neighbor(delta: number) {
    const next = selected + delta;
    if (progress !== 1 || next < 0 || next >= days.length) return;
    selected = next;
    updateLabels();
    draw(1);
    if (!motion.matches)
      marks
        .querySelector('[data-r="moving"]')
        ?.animate([{ opacity: 0.25, transform: `translateX(${delta * 12}px)` }, { opacity: 1, transform: "none" }], {
          duration: 225,
          easing: "ease-out",
        });
  }

  /** The projects of the days shown; the ones past the palette share an entry. */
  function renderKey() {
    const present = new Set(days.flatMap((day) => day.blocks.map((block) => block.project)));
    const named = projects.flatMap(({ id, name }) => (present.has(id) && slots.has(id) ? [{ name, color: slots.get(id) }] : []));
    if (named.length < present.size || days.some((day) => day.pieces.some((piece) => piece.merged)))
      named.push({ name: "Прочее", color: undefined });
    $("key").innerHTML = named
      .map(({ name, color }) => `<div title="${escape(name)}"><i class="${swatch(color)}"></i><span>${escape(name)}</span></div>`)
      .join("");
  }

  function hideTip() {
    tip.hidden = true;
    for (const el of Array.from($("sessions").children)) el.classList.remove("ut-hl");
  }
  function showTip(button: HTMLElement | null, event?: PointerEvent) {
    if (!button || mode === "moving" || direction) return;
    const i = Number(button.dataset.index);
    const rect = plot.getBoundingClientRect();
    const inDay = mode === "day";
    const day = days[inDay ? selected : i];
    if (day === undefined) return;
    const pointer = event?.type === "pointermove";
    const x = pointer && event ? event.clientX - rect.x : (width * (i + 0.5)) / targets.children.length;
    const y = pointer && event ? event.clientY - rect.y : height / 2;
    const hit = height - y;
    const section = inDay ? day.pieces[i] : undefined;
    const struck = inDay ? undefined : columns[i]?.blocks.find((block) => hit >= block.offset && hit <= block.offset + block.size)?.project;
    const total = totalOf(day);
    const share = (part: { tokens: number }) => `${decimal(total.tokens ? (part.tokens / total.tokens) * 100 : 0)}%`;
    let html = `<strong>${section ? escape(nameOf(section)) : `${dateOf(i)} · ${sessionCount(countOf(day))}`}</strong><span class="text-muted-foreground">${escape(both(section ?? total))}</span>`;
    if (section) {
      const where = section.merged ? "" : `<i class="${swatch(section.color)}"></i>${escape(projectName(section.project))} · `;
      html += `<span class="text-muted-foreground">${where}${share(section)} токенов дня</span>`;
      if (!section.merged && family(section)) html += `<span class="text-muted-foreground">${family(section)}</span>`;
    } else {
      const biggest = [...day.blocks].sort((a, b) => b.tokens - a.tokens);
      const rows = biggest.filter((block, k) => k < TIP_ROWS || block.project === struck);
      for (const block of rows)
        html += `<span class="ut-row${block.project === struck ? " ut-on" : ""}"><i class="${swatch(block.color)}"></i>${escape(projectName(block.project))}<b>${share(block)}</b></span>`;
      if (biggest.length > rows.length) html += `<span class="text-muted-foreground">и ещё ${biggest.length - rows.length}</span>`;
    }
    if (inDay && section) {
      for (const [k, el] of Array.from($("sessions").children).entries()) el.classList.toggle("ut-hl", i === k);
      html +=
        section.id === REST
          ? `<span class="text-muted-foreground">${(section.merged ?? []).slice(0, 6).map(({ id }) => escape(entities.get(id)?.short ?? "")).join(", ")}${(section.merged?.length ?? 0) > 6 ? "…" : ""}</span>`
          : appOf(section.id)
            ? `<span class="ut-go text-blue-500">Открыть в ${escape(appOf(section.id))} ↗</span>`
            : "";
    }
    if (tip.hidden || tip.innerHTML !== html) tip.innerHTML = html;
    tip.hidden = false;
    const dx = x + tip.offsetWidth + 15 <= width ? x + 12 : x - 12 - tip.offsetWidth;
    tip.style.left = `${Math.max(0, dx)}px`;
    tip.style.top = `${Math.max(-13, Math.min(height - tip.offsetHeight, y - tip.offsetHeight - 12))}px`;
  }

  targets.onpointermove = (event) => {
    if (event.pointerType !== "touch") showTip((event.target as HTMLElement).closest("button"), event);
  };
  targets.onpointerleave = hideTip;
  targets.addEventListener("focusout", hideTip);
  targets.addEventListener("focusin", (event) => {
    const target = event.target as HTMLElement;
    if (target.matches(":focus-visible")) showTip(target);
  });
  targets.onclick = (event) => {
    const button = (event.target as HTMLElement).closest("button");
    if (!button) return;
    const index = Number(button.dataset.index);
    if (mode === "days") choose(index);
    else if (mode === "day") {
      const piece = days[selected]?.pieces[index];
      if (piece?.id === REST) {
        const rest = $("list").querySelector("details");
        if (rest && rest.offsetWidth) {
          rest.open = true;
          rest.scrollIntoView({ block: "nearest" });
        } else showTip(button);
      } else if (piece) handlers.onOpen(piece.id);
    }
  };
  $("back").onclick = back;
  $("prev").onclick = () => neighbor(-1);
  $("next").onclick = () => neighbor(1);
  $("earlier").onclick = () => handlers.onShift(-1);
  $("later").onclick = () => handlers.onShift(1);
  $("zoom").onclick = () => {
    const previous = scale();
    zoom = !zoom;
    updateLabels();
    draw(progress);
    if (!motion.matches) {
      const timing = { duration: 280, easing: "cubic-bezier(.2,.8,.2,1)" };
      marks.querySelector('[data-r="moving"]')?.animate([{ transform: `scaleY(${scale() / previous})` }, { transform: "scaleY(1)" }], timing);
      $("sessions").animate([{ opacity: 0 }, { opacity: 1 }], timing);
    }
  };
  $("metric").onclick = () => {
    tokens = !tokens;
    handlers.onMetric(tokens);
    layout();
  };
  const onKey = (event: KeyboardEvent) => {
    if (!root.isConnected || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    // Keys typed into a field elsewhere on the page are not the chart's.
    const target = event.target as HTMLElement | null;
    if (target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable=false])")) return;
    if (event.key === "Escape" && (progress || direction)) {
      hideTip();
      back();
    }
    if (progress !== 1) return;
    if (event.key === "ArrowRight") neighbor(1);
    if (event.key === "ArrowLeft") neighbor(-1);
  };
  document.addEventListener("keydown", onKey);
  const resize =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          hideTip();
          layout();
        });
  resize?.observe(plot);

  return {
    update(input, wantTokens) {
      const sameRange = input.key === shownKey;
      shownKey = input.key;
      tokens = wantTokens;
      prepare(input);
      if (!sameRange) {
        // A new range starts on the overview, with today's column selected for the keyboard.
        stop();
        progress = 0;
        selected = days.length - 1;
      }
      layout();
    },
    open(day) {
      const index = days.findIndex((item) => localKey(item.date) === day);
      if (index >= 0) choose(index);
    },
    destroy() {
      stop();
      resize?.disconnect();
      document.removeEventListener("keydown", onKey);
      root.innerHTML = "";
    },
  };
}

function localKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
