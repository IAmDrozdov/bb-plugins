import type { Advice } from "./advisor";
import type { Entry } from "./schema";
import type { Strings } from "./strings";

/** Between two estimates of one thread: kept by the server, and by the window for its own repeats. */
export const PAUSE_MS = 120_000;

export function canEstimate(row: Entry) {
  return (
    row.state === "working" &&
    !row.stale &&
    !row.end &&
    !row.estimate &&
    !row.background.length &&
    !row.workflows &&
    !row.waitingFor.length &&
    !row.questions.length &&
    row.reason !== "stopping"
  );
}

export function stamp(row: Entry) {
  return JSON.stringify([row.message, row.planAt, row.tool, row.action, row.actionFailed, row.reason, row.waitingFor, row.background, row.workflows]);
}

export function timeLeft(advice: Advice, now: number, { ai: t }: Strings) {
  if (!advice.range) return null;
  const elapsed = Math.max(0, Math.floor((now - advice.at) / 60000));
  const { min, max } = advice.range;
  if (elapsed >= max) return null;
  return elapsed < min ? t.between(min - elapsed, max - elapsed) : t.upTo(max - elapsed);
}
