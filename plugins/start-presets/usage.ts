// A provider's usage limits as the New thread screen shows them.
import { z } from "zod";

const windowSchema = z.object({
  label: z.string(),
  usedPercent: z.number(),
  resetsAt: z.string().nullable(),
  kind: z.string().optional(),
  model: z.string().nullish(),
});

export const usageSchema = z.object({ status: z.string(), windows: z.array(windowSchema) });
export type Usage = z.infer<typeof usageSchema>;
export type UsageWindow = z.infer<typeof windowSchema>;

const PERIODS: Record<string, string> = { "five-hour": "5h", daily: "1d", weekly: "7d" };

/** "7d", or "7d · Fable" for one model: the wording of bb's own usage card. */
export function windowLabel(window: UsageWindow): string {
  const period = PERIODS[window.kind ?? ""];
  if (period === undefined) return window.label;
  return window.model ? `${period} · ${window.label}` : period;
}

/** "3d 14h" until the reset; null when it is unknown or past. */
export function untilReset(resetsAt: string | null, now: number): string | null {
  const minutes = resetsAt === null ? NaN : Math.ceil((Date.parse(resetsAt) - now) / 60_000);
  if (!(minutes > 0)) return null;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

const PROBLEMS: Record<string, string> = {
  not_installed: "Провайдер не установлен",
  unauthenticated: "Нет входа в аккаунт провайдера",
  expired: "Вход в аккаунт провайдера истёк",
  error: "Не удалось получить лимиты",
};

/** Why there are no bars to show, or null when there are. */
export function usageProblem(usage: Usage): string | null {
  if (usage.status !== "ok") return PROBLEMS[usage.status] ?? "Провайдер не сообщает лимиты";
  return usage.windows.length === 0 ? "Провайдер не сообщает лимиты" : null;
}
