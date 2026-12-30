// How full the plan limits are of the provider and the model a chat uses.
import { useEffect, useState } from "react";
import { experimental_useEnvironment as useEnvironment, experimental_useThread as useThread, useSdk } from "@get-bb/plugin-sdk/app";
import type { Strings } from "./strings";

/** A window of a plan, in the shape bb reports it. */
export interface LimitWindow {
  label: string;
  usedPercent: number;
  resetsAt: string | null;
  kind?: string;
  /** The family of models it counts, such as `fable`; none for all of them. */
  model?: string | null;
  /** A cap on money, not a window of the plan. */
  cost?: unknown;
}

export interface Limit {
  percent: number;
  text: string;
}

/** bb's own card of limits turns orange and red here. */
const NEARLY_FULL = 80;
const FULL = 95;
export const limitLevel = (percent: number) => (percent >= FULL ? "full" : percent >= NEARLY_FULL ? "high" : "low");

/** Some providers tell the window only by its label. */
const LABELS: [RegExp, string][] = [[/^month/i, "monthly"], [/^week/i, "weekly"], [/^dai/i, "daily"]];
function nameOf({ kind, label, model }: LimitWindow, { windows }: Strings) {
  if (model) return label;
  return windows[kind ?? ""] ?? windows[LABELS.find(([known]) => known.test(label))?.[1] ?? ""] ?? label;
}

/** `fable` counts `claude-fable-5`; a group such as `Claude and GPT` counts the models of either. */
function counts(window: LimitWindow, model: string | undefined) {
  if (!window.model) return true;
  const id = model?.toLowerCase() ?? "";
  return window.model.toLowerCase().split(/\s+and\s+|[,&]/).some((family) => family.trim() !== "" && id.includes(family.trim()));
}

/** "15:37" today, "1 Jan" on another day, in the time zone of the reader. */
function when(at: number, now: number, { locale }: Strings) {
  const date = new Date(at);
  return date.toDateString() === new Date(now).toDateString()
    ? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString(locale, { day: "numeric", month: "short" });
}

/** The fullest window that counts for the model: it is the one that stops the chat. */
export function limitOf(windows: readonly LimitWindow[] | null, model: string | undefined, now: number, words: Strings): Limit | null {
  let fullest: LimitWindow | null = null;
  for (const window of windows ?? []) {
    if (window.cost || !counts(window, model)) continue;
    // It has started anew since the reading.
    if (window.resetsAt !== null && Date.parse(window.resetsAt) <= now) continue;
    if (fullest === null || window.usedPercent > fullest.usedPercent) fullest = window;
  }
  if (fullest === null) return null;
  const percent = Math.min(Math.max(Math.round(fullest.usedPercent), 0), 100);
  const reset = fullest.resetsAt === null ? NaN : Date.parse(fullest.resetsAt);
  return { percent, text: `${words.percent(percent)} · ${nameOf(fullest, words)}${Number.isNaN(reset) ? "" : words.resets(when(reset, now, words))}` };
}

/** What another plugin says of the account it has chosen for the chat. Null when it says nothing. */
export function parseLimits(text: string | null | undefined): LimitWindow[] | null {
  if (!text) return null;
  try {
    const list: unknown = JSON.parse(text);
    if (!Array.isArray(list)) return null;
    return list.filter(
      (window): window is LimitWindow =>
        typeof window?.label === "string" && typeof window.usedPercent === "number" && (window.resetsAt === null || typeof window.resetsAt === "string"),
    );
  } catch {
    return null;
  }
}

/** For some providers each reading starts a process, so all chats share one, and a turn that ends asks at most this often. */
const FRESH_MS = 60_000;
const POLL_MS = 120_000;
export const readings = new Map<string, { at: number; windows: Promise<LimitWindow[] | null> }>();
/** Another plugin may know the account better than bb, which reads only its own. It gets this long to say so. */
const WAIT_MS = 400;

/** Renders again when the next window starts anew: a chat nobody writes in would go on showing the old number. */
function useResets(windows: readonly LimitWindow[] | null) {
  const [, tick] = useState(0);
  const resets = (windows ?? []).flatMap(({ resetsAt }) => (resetsAt === null ? [] : [Date.parse(resetsAt) - Date.now()])).filter((left) => left > 0);
  const next = Math.min(...resets);
  const at = Number.isFinite(next) ? Math.round((Date.now() + next) / 1000) : null;
  useEffect(() => {
    // Longer than a day, the readings in between come first.
    if (at === null || at * 1000 - Date.now() > 24 * 60 * 60_000) return;
    const timer = setTimeout(() => tick((now) => now + 1), at * 1000 - Date.now() + 1000);
    return () => clearTimeout(timer);
  }, [at]);
}

/** `given` comes from another plugin and counts in place of a reading. */
export function useLimits(threadId: string, environmentId: string | undefined, providerId: string | undefined, given: LimitWindow[] | null): LimitWindow[] | null {
  const sdk = useSdk();
  const status = useThread(threadId).thread?.status;
  const hostId = useEnvironment(environmentId ?? "").environment?.hostId ?? undefined;
  const [read, setRead] = useState<{ of: string; windows: LimitWindow[] } | null>(null);
  const of = `${hostId} ${providerId}`;
  const own = given === null;
  useEffect(() => {
    if (!own || providerId === undefined) return;
    let live = true;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      let reading = readings.get(of);
      if (reading === undefined || Date.now() - reading.at > FRESH_MS) {
        const windows = sdk.system.usageLimits({ providerId, hostId }).then(
          ({ [providerId]: usage }) => (usage === undefined ? [] : usage.status === "ok" ? (usage.windows as LimitWindow[]) : null),
          () => null,
        );
        reading = { at: Date.now(), windows };
        readings.set(of, reading);
      }
      void reading.windows.then((windows) => {
        // A failed reading keeps the last one. A provider that is not there has no limits to tell.
        if (!live || windows === null) return;
        setRead((now) => (now?.of === of && JSON.stringify(now.windows) === JSON.stringify(windows) ? now : { of, windows }));
      });
    };
    const first = setTimeout(load, WAIT_MS);
    const timer = setInterval(load, POLL_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      live = false;
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
    // A turn that starts or ends has used some of the limit.
  }, [sdk, own, providerId, hostId, of, status]);
  const windows = own ? (read?.of === of ? read.windows : null) : given;
  useResets(windows);
  return windows;
}
