// Whether a message may start a turn while its thread, or everything, is on pause.
export interface HoldState {
  /** When each paused thread was paused. */
  paused: ReadonlyMap<string, { pausedAt: number }>;
  /** Everything is on pause, except the threads the user has written to since. */
  quiet: { since: number; released: ReadonlySet<string> } | null;
}

export interface Ask {
  threadId: string;
  initiator: "user" | "agent" | "system" | "mixed";
  senderThreadId: string | null;
  /** The queued messages it sends; empty when the message goes straight in. */
  queued: readonly { initiator: "user" | "agent" | "system"; createdAt: number }[];
}

/** Who wants the message sent. bb counts what its automations send as the user's own. */
export const author = <T extends string>(initiator: T, originPluginId: string | null): T | "system" => (originPluginId === "automations" ? "system" : initiator);

/** `release`: the user wants this thread now, so its pause is over. */
export type Verdict = "proceed" | "wait" | "release";

export function judge(state: HoldState, ask: Ask): Verdict {
  const own = state.paused.get(ask.threadId);
  const quiet = state.quiet !== null && !state.quiet.released.has(ask.threadId) ? state.quiet : null;
  const since = own?.pausedAt ?? quiet?.since;
  if (since === undefined) return "proceed";
  // What the user queued before the pause belongs to the work that is paused.
  const fromUser = ask.queued.length === 0 ? ask.initiator === "user" : ask.queued.some((message) => message.initiator === "user" && message.createdAt >= since);
  if (fromUser) return "release";
  // A thread the user works in during the pause may use threads that are not paused themselves.
  if (own === undefined && ask.senderThreadId !== null && state.quiet?.released.has(ask.senderThreadId)) return "release";
  return "wait";
}
