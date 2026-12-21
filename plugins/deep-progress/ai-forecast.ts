import type { Advice } from "./advisor";
import type { Entry } from "./schema";

export function canEstimate(row: Entry) {
  return (
    row.state === "working" &&
    !row.stale &&
    !row.end &&
    !row.estimate &&
    !row.background.length &&
    !row.waitingFor.length &&
    !row.questions.length &&
    row.reason !== "Останавливается"
  );
}

export function stamp(row: Entry) {
  return JSON.stringify([row.message, row.planAt, row.action, row.reason, row.waitingFor, row.background]);
}

export function timeLeft(advice: Advice, now: number) {
  if (!advice.range) return null;
  const elapsed = Math.max(0, Math.floor((now - advice.at) / 60000));
  const { min, max } = advice.range;
  if (elapsed >= max) return null;
  return elapsed < min ? `≈ ${min - elapsed}–${max - elapsed} мин` : `до ${max - elapsed} мин`;
}
