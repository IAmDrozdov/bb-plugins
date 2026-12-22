// A provider's usage limits as the New thread screen shows them.
import { z } from "zod";

const costSchema = z.object({ usedUsdCents: z.number(), limitUsdCents: z.number() });

const windowSchema = z.object({
  label: z.string(),
  usedPercent: z.number(),
  resetsAt: z.string().nullable(),
  kind: z.string().optional(),
  model: z.string().nullish(),
  cost: costSchema.nullish(),
});

/** Pay-as-you-go money spent with no limit set, which no usage window can carry. */
const spendSchema = z.object({ usedUsdCents: z.number(), resetsAt: z.string().nullable() });

export const usageSchema = z.object({
  status: z.string(),
  windows: z.array(windowSchema),
  spend: spendSchema.nullish(),
  /** The spend is still being read; ask again in a few seconds. */
  spendPending: z.boolean().optional(),
});
export type Usage = z.infer<typeof usageSchema>;
export type UsageWindow = z.infer<typeof windowSchema>;
export type Spend = z.infer<typeof spendSchema>;

/** The method every usage source answers; bb's own footer card reads the same. */
export const LIST_METHOD = "provider-usage.v1.listResources";
export const GET_METHOD = "provider-usage.v1.getResource";

export const listedSchema = z.object({
  resources: z.array(
    z.object({ id: z.string(), providerId: z.string(), scope: z.object({ hostId: z.string().optional() }).passthrough() }).passthrough(),
  ),
});
export type Listed = z.infer<typeof listedSchema>["resources"][number];

export const readingSchema = z.object({
  usage: z
    .object({
      status: z.string(),
      windows: z
        .array(
          z
            .object({
              label: z.string(),
              usedPercent: z.number(),
              resetsAt: z.string().nullable(),
              kind: z.string().nullish(),
              model: z.string().nullish(),
              cost: costSchema.nullish(),
            })
            .passthrough(),
        )
        .optional(),
    })
    .passthrough(),
});

/** The resource of this provider, the one on the given machine first. */
export function pickResource<T extends Listed>(resources: T[], providerId: string, hostId: string | null): T | null {
  const own = resources.filter((resource) => resource.providerId === providerId);
  return own.find((resource) => resource.scope.hostId === hostId) ?? own[0] ?? null;
}

/** A usage source's reading in the shape the rows draw. */
export function fromReading(reading: z.infer<typeof readingSchema>): Usage {
  const { status } = reading.usage;
  if (status !== "ok") return { status, windows: [] };
  const windows = (reading.usage.windows ?? []).map(({ label, usedPercent, resetsAt, kind, model, cost }) => ({
    label,
    usedPercent,
    resetsAt,
    ...(kind ? { kind } : {}),
    model: model ?? null,
    cost: cost ?? null,
  }));
  return { status, windows };
}

const grokSchema = z.object({
  status: z.string(),
  resetsAt: z.string().nullish(),
  payAsYouGo: z.object({ usedCents: z.number().nullish(), limitCents: z.number().nullish() }).passthrough().nullish(),
});

/** Spend from `grok usage --json`; null when there is none, or a limit makes bb show it as a window already. */
export function grokSpend(json: unknown): Spend | null {
  const parsed = grokSchema.safeParse(json);
  if (!parsed.success || parsed.data.status !== "ok") return null;
  const pay = parsed.data.payAsYouGo;
  if (pay?.usedCents == null || pay.usedCents <= 0 || (pay.limitCents ?? 0) > 0) return null;
  return { usedUsdCents: pay.usedCents, resetsAt: parsed.data.resetsAt ?? null };
}

const PERIODS: Record<string, string> = { "five-hour": "5h", daily: "1d", weekly: "7d" };

/** "7d", or "7d · Fable" for one model: the wording of bb's own usage card. */
export function windowLabel(window: UsageWindow): string {
  const period = PERIODS[window.kind ?? ""];
  if (period === undefined) return window.label;
  return window.model ? `${period} · ${window.label}` : period;
}

/** "$500.74"; whole dollars drop the cents unless asked to keep them. */
export function dollars(cents: number, keepCents = true): string {
  const fraction = keepCents || cents % 100 !== 0 ? 2 : 0;
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: fraction, maximumFractionDigits: 2 }).format(cents / 100);
}

/** "42%", or "$12.50 / $50" for a window measured in money. */
export function windowValue(window: UsageWindow): string {
  if (window.cost) return `${dollars(window.cost.usedUsdCents)} / ${dollars(window.cost.limitUsdCents, false)}`;
  return `${Math.round(window.usedPercent)}%`;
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
  return usage.windows.length === 0 && !usage.spend ? "Провайдер не сообщает лимиты" : null;
}
