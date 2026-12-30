// Which plan window stopped a Codex turn, and what the chat says about it. No I/O.

export type WindowKind = "five-hour" | "weekly" | "other";
/** The window that keeps the account closed the longest. */
export interface Block {
  window: WindowKind;
  resetsAt: number;
}

interface SnapshotWindow {
  providerKey: string | null;
  label: string | null;
  status: string;
  resetsAtMs: number | null;
}
interface UsageWindow {
  kind: string;
  usedPercent: number;
  resetsAt: string | null;
  model: string | null;
}

const last = (blocks: Block[]): Block | null =>
  blocks.reduce<Block | null>((found, each) => (found === null || each.resetsAt > found.resetsAt ? each : found), null);

function kindOf(label: string | null): WindowKind {
  if (/week/i.test(label ?? "")) return "weekly";
  return /session|5.?h/i.test(label ?? "") ? "five-hour" : "other";
}

/** From the limits bb keeps with a thread. `individual-limit` is a cap on money, not a window of the plan. */
export function blockOf(windows: readonly SnapshotWindow[], now: number): Block | null {
  return last(
    windows.flatMap(({ providerKey, label, status, resetsAtMs }) =>
      status === "blocked" && providerKey !== "individual-limit" && resetsAtMs !== null && resetsAtMs > now
        ? [{ window: kindOf(label), resetsAt: resetsAtMs }]
        : [],
    ),
  );
}

const PLAN_WINDOWS: Record<string, WindowKind> = { "five-hour": "five-hour", weekly: "weekly", daily: "other" };

/** From the usage of the account: a new thread fails before Codex has told it about any window. Other kinds cap money. */
export function blockOfUsage(windows: readonly UsageWindow[], now: number): Block | null {
  return last(
    windows.flatMap(({ kind, usedPercent, resetsAt, model }) => {
      const at = resetsAt === null ? NaN : Date.parse(resetsAt);
      const window = PLAN_WINDOWS[kind];
      return window === undefined || usedPercent < 100 || model !== null || !(at > now) ? [] : [{ window, resetsAt: at }];
    }),
  );
}

/** `waiting`: a retry is queued. `manual`: nobody goes on with the thread. `none`: nothing to say about it. */
export type Next = "waiting" | "manual" | "none";
export interface Limit extends Block {
  seq: number;
  next: Next;
  /** The words of Codex. */
  said: string;
}
