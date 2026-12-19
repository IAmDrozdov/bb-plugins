// The calendar of «Токены и лимиты»: a year of days as squares, the darker the more, after GitHub's contributions.
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { experimental_useCodeTheme } from "@get-bb/plugin-sdk/app";
import { cn } from "@/lib/utils";
import { dayDate, shiftDay } from "./day";
import { legend, median, stepOf, textOf, tokenText, valueOf, weeksTo, type HeatDay, type Measure } from "./heat";
import type { HeatView } from "./server";

// One green hue, checked for even steps and contrast on the light and the dark card.
// Chosen by bb's own mode: Tailwind's dark: variant here follows the system, which may differ.
const EMPTY = "color-mix(in srgb, currentColor 7%, transparent)";
const FILLS = {
  light: [EMPTY, "#62c584", "#33a65b", "#1c8441", "#0f602c", "#063d1a"],
  dark: [EMPTY, "#1b5c37", "#1f7f45", "#27a458", "#4dcf78", "#a5f5bb"],
};
const WEEKS = 53;
const GAP = 3;
const LABELS = 28;
const MIN_CELL = 11;
const MAX_CELL = 16;
const TIP = 210;
const WEEKDAYS = ["Пн", "", "Ср", "", "Пт", "", ""];
const month = new Intl.DateTimeFormat("ru", { month: "short" });
const fullDate = new Intl.DateTimeFormat("ru", { weekday: "short", day: "numeric", month: "long" });

function plural(count: number, one: string, few: string, many: string): string {
  const tens = count % 100, ones = count % 10;
  const word = tens >= 11 && tens <= 14 ? many : ones === 1 ? one : ones >= 2 && ones <= 4 ? few : many;
  return `${count.toLocaleString("ru")} ${word}`;
}
/** The day's value of the chosen measure in words, the only number the calendar talks about. */
function say(day: HeatDay | undefined, measure: Measure): string {
  const value = valueOf(day, measure);
  if (value === null) return "Ещё не посчитано, нажмите «Обновить»";
  if (measure === "tokens") return value === 0 ? "Токенов нет" : `${tokenText(value)} токенов`;
  if (measure === "messages") return value === 0 ? "Сообщений нет" : plural(value, "сообщение", "сообщения", "сообщений");
  return value === 0 ? "Сессий нет" : plural(value, "сессия", "сессии", "сессий");
}

/** As many of the latest weeks as fit, a full year on a wide card. */
function useGrid() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = box.current;
    if (node === null) return;
    const measure = () => setWidth(node.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const room = width === 0 ? Infinity : width - LABELS + GAP;
  const count = Math.max(4, Math.min(WEEKS, Math.floor(room / (MIN_CELL + GAP))));
  const cell = Math.max(MIN_CELL, Math.min(MAX_CELL, Math.floor((room / count) * 2) / 2 - GAP));
  return { box, width, count, cell };
}

export function HeatCalendar({ data, measure, onOpen }: { data: HeatView; measure: Measure; onOpen: (day: string) => void }) {
  const { box, width, count, cell } = useGrid();
  const fills = FILLS[experimental_useCodeTheme().mode];
  const byDay = useMemo(() => new Map(data.days.map((day) => [day.day, day])), [data]);
  const weeks = useMemo(() => weeksTo(data.today, count), [data.today, count]);
  const [focused, setFocused] = useState(data.today);
  const [shown, setShown] = useState<{ day: string; x: number } | null>(null);
  /** On touch the first tap shows the numbers and the second opens the day. */
  const tapped = useRef<string | null>(null);
  const first = weeks[0]![0]!;
  const current = focused >= first && focused <= data.today ? focused : data.today;

  const values = data.days
    .filter((day) => day.day >= first)
    .map((day) => valueOf(day, measure) ?? 0)
    .filter((value) => value > 0);
  const total = values.reduce((sum, value) => sum + value, 0);

  const show = (day: string, button: HTMLElement) =>
    setShown({ day, x: button.offsetLeft + cell / 2 });
  const onKey = (event: KeyboardEvent) => {
    const step = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = shiftDay(current, step);
    if (next < first || next > data.today) return;
    setFocused(next);
    box.current?.querySelector<HTMLElement>(`[data-day="${next}"]`)?.focus();
  };

  const tipDay = shown === null ? undefined : byDay.get(shown.day);
  const split = tipDay?.detail ?? null;
  const pitch = cell + GAP;
  return (
    <div className="flex flex-col gap-4">
      <div ref={box} className="relative" onPointerLeave={() => setShown(null)}>
        <div aria-hidden className="relative h-5 text-[11px] leading-4 text-muted-foreground">
          {weeks.map((week, i) => {
            const start = week[0]!;
            // A month is named over the first week that begins in it; the first column's only if the next name is not on top of it.
            const fresh = i === 0 ? weeks[2]?.[0]?.slice(0, 7) === start.slice(0, 7) : weeks[i - 1]![0]!.slice(0, 7) !== start.slice(0, 7);
            return fresh && i < count - 1 ? (
              <span key={start} className="absolute whitespace-nowrap" style={{ left: LABELS + i * pitch }}>
                {month.format(dayDate(start)).replace(".", "")}
              </span>
            ) : null;
          })}
        </div>
        <div className="flex">
          <div aria-hidden className="shrink-0 text-[11px] text-muted-foreground" style={{ width: LABELS }}>
            {WEEKDAYS.map((name, i) => (
              <div key={i} style={{ height: cell, lineHeight: `${cell}px`, marginBottom: GAP }}>
                {name}
              </div>
            ))}
          </div>
          <div role="group" aria-label="Календарь расхода по дням" className="flex" style={{ gap: GAP }} onKeyDown={onKey}>
            {weeks.map((week) => (
              <div key={week[0]} className="flex shrink-0 flex-col" style={{ gap: GAP, width: cell }}>
                {week.map((day) => {
                  const entry = byDay.get(day);
                  const value = valueOf(entry, measure);
                  return (
                    <button
                      key={day}
                      type="button"
                      data-day={day}
                      data-step={stepOf(value ?? 0, measure, data.provider)}
                      tabIndex={day === current ? 0 : -1}
                      aria-label={`${fullDate.format(dayDate(day))}: ${say(entry, measure)}`}
                      onPointerEnter={(event) => show(day, event.currentTarget)}
                      onFocus={(event) => {
                        setFocused(day);
                        show(day, event.currentTarget);
                      }}
                      onBlur={() => setShown(null)}
                      onClick={(event) => {
                        const touch = (event.nativeEvent as PointerEvent).pointerType === "touch";
                        const again = tapped.current === day;
                        tapped.current = day;
                        if (entry !== undefined && entry.tokens > 0 && (!touch || again)) onOpen(day);
                      }}
                      style={{ width: cell, height: cell, backgroundColor: fills[stepOf(value ?? 0, measure, data.provider)] }}
                      className={cn(
                        "today-heat-cell block shrink-0 rounded-[3px] p-0 transition-[background-color,box-shadow] duration-[350ms] ease-[cubic-bezier(0.32,0.72,0,1)] hover:ring-1 hover:ring-foreground/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                        entry === undefined || entry.tokens === 0 ? "cursor-default" : "cursor-pointer",
                      )}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
        {shown === null ? null : (
          <div
            role="status"
            className="pointer-events-none absolute z-10 rounded-[11px] border border-border bg-popover px-3 py-2.5 text-xs tabular-nums text-popover-foreground shadow-md"
            style={{
              // Beside the cell: the card clips whatever rises above its body.
              top: 0,
              left: shown.x + cell + TIP + 8 <= width ? shown.x + cell : Math.max(0, shown.x - cell - TIP),
              width: TIP,
            }}
          >
            <p className="text-muted-foreground first-letter:uppercase">{fullDate.format(dayDate(shown.day))}</p>
            <p className="mt-1 text-sm font-semibold">{say(tipDay, measure)}</p>
            {measure === "tokens" && split !== null && tipDay!.tokens > 0 ? (
              <dl className="mt-1.5 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-muted-foreground">
                <dt>чтение кэша</dt>
                <dd className="text-right">{tokenText(split.read)}</dd>
                <dt>запись</dt>
                <dd className="text-right">{tokenText(split.written)}</dd>
              </dl>
            ) : null}
            {tipDay !== undefined && tipDay.tokens > 0 ? (
              <p className="mt-2 text-muted-foreground">Нажмите: сессии этого дня</p>
            ) : null}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 text-xs tabular-nums text-muted-foreground">
        <p>
          <b className="font-semibold text-foreground">{textOf(total, measure)}</b> за{" "}
          {plural(values.length, "активный день", "активных дня", "активных дней")} · обычный день{" "}
          <b className="font-semibold text-foreground">{textOf(median(values), measure)}</b> · максимум{" "}
          <b className="font-semibold text-foreground">{textOf(Math.max(0, ...values), measure)}</b>
        </p>
        <ul aria-label="Шкала" className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {legend(measure, data.provider).map((label, i) => (
            <li key={label} className="flex items-center gap-1.5 whitespace-nowrap">
              <i aria-hidden className="size-[11px] rounded-[3px]" style={{ backgroundColor: fills[i + 1] }} />
              {label}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
