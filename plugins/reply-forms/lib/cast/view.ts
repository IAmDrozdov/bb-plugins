// Small sums behind the TV controls on the page.
export type Box = { left: number; top: number; right: number; bottom: number };

const WIDTH = 264;
const EDGE = 8;
/** Room for the title and three devices; the panel itself never grows past the window. */
const LIKELY_HEIGHT = 200;

/** `75` as `1:15`, `3675` as `1:01:15`. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const two = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  return hours > 0 ? `${hours}:${two(minutes)}:${two(whole % 60)}` : `${minutes}:${two(whole % 60)}`;
}

/** The TV reports only changes, so the seconds since the last report are added here. */
export function timeNow(state: { phase: string; time: number; duration: number | null }, passed: number): number {
  const time = state.phase === "playing" ? state.time + Math.max(0, passed) / 1000 : state.time;
  return state.duration === null ? time : Math.min(time, state.duration);
}

/** Under the button and flush with its outer edge, or over it when the window ends sooner. */
export function placeMenu(box: Box, window: { width: number; height: number }, side: "left" | "right" = "right") {
  const flush = side === "right" ? window.width - box.right : window.width - box.left - WIDTH;
  const right = Math.min(Math.max(EDGE, flush), Math.max(EDGE, window.width - WIDTH - EDGE));
  const below = window.height - box.bottom;
  if (below < LIKELY_HEIGHT && box.top > below) return { right, bottom: Math.max(EDGE, window.height - box.top + 6), top: "auto" };
  return { right, top: Math.max(EDGE, box.bottom + 6), bottom: "auto" };
}

/** The button's box as the framed page sees it, moved to where the frame is. Null for anything that is not a box. */
export function boxInWindow(raw: unknown, frame: { left: number; top: number }): Box | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { left, top, right, bottom } = raw as Record<string, unknown>;
  const numbers = [left, top, right, bottom];
  if (!numbers.every((value) => typeof value === "number" && Number.isFinite(value))) return null;
  const [l, t, r, b] = numbers as [number, number, number, number];
  return { left: l + frame.left, top: t + frame.top, right: r + frame.left, bottom: b + frame.top };
}
