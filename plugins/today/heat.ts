// The calendar's numbers: its measures, their color steps and the grid of weeks.
import { dayDate, shiftDay } from "./day";
import type { HeatView, Scope } from "./server";

export type HeatDay = HeatView["days"][number];
export type Measure = "tokens" | "messages" | "sessions";

const M = 1e6;
/**
 * Lower bounds of steps 2 to 5 (README, «The calendar»).
 * Fixed, so a cell never changes color because of other days.
 */
const STEPS: Record<Measure, Record<"claude" | "codex", [number, number, number, number]>> = {
  tokens: { claude: [50 * M, 150 * M, 400 * M, 1000 * M], codex: [5 * M, 15 * M, 40 * M, 100 * M] },
  messages: { claude: [5, 15, 30, 60], codex: [5, 15, 30, 60] },
  sessions: { claude: [3, 6, 12, 25], codex: [3, 6, 12, 25] },
};
/** Everything together takes the Claude steps, the wider ones. */
const family = (provider: Scope) => (provider === "codex" ? "codex" : "claude");
export const MEASURES: { id: Measure; title: string }[] = [
  { id: "tokens", title: "Токены" },
  { id: "messages", title: "Сообщения" },
  { id: "sessions", title: "Сессии" },
];

/** The day's value; null when the stored counts have no split for it. */
export function valueOf(day: HeatDay | undefined, measure: Measure): number | null {
  if (day === undefined) return 0;
  if (measure === "tokens" || measure === "sessions") return day[measure];
  return day.detail === null ? null : day.detail.messages;
}

/** 0 for an empty day, else 1 to 5. */
export function stepOf(value: number, measure: Measure, provider: Scope): number {
  return value <= 0 ? 0 : 1 + STEPS[measure][family(provider)].filter((bound) => value >= bound).length;
}

const decimal = (value: number) => value.toLocaleString("ru", { maximumFractionDigits: value < 10 ? 1 : 0 });
export function tokenText(tokens: number): string {
  if (tokens >= 999.5 * M) return `${(tokens / 1e9).toLocaleString("ru", { maximumFractionDigits: 1 })}B`;
  if (tokens >= M / 10) return `${decimal(tokens / M)}M`;
  return `${Math.round(tokens / 1000)}K`;
}
export const textOf = (value: number, measure: Measure) =>
  measure === "tokens" ? tokenText(value) : Math.round(value).toLocaleString("ru");

/** What each color means, from step 1 to 5: «< 50M», «50M+», …. */
export const legend = (measure: Measure, provider: Scope): string[] => {
  const bounds = STEPS[measure][family(provider)];
  return [`< ${textOf(bounds[0], measure)}`, ...bounds.map((bound) => `${textOf(bound, measure)}+`)];
};

/** Weeks from Monday, the last one holding `today`; days after today are left out. */
export function weeksTo(today: string, count: number): string[][] {
  const monday = shiftDay(today, -((dayDate(today).getDay() + 6) % 7));
  return Array.from({ length: count }, (_, i) => {
    const start = shiftDay(monday, -7 * (count - 1 - i));
    return Array.from({ length: 7 }, (_, d) => shiftDay(start, d)).filter((day) => day <= today);
  });
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  if (sorted.length === 0) return 0;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
