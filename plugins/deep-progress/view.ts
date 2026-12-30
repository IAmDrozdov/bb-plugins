import type { Check, Entry } from "./schema";
import type { Strings } from "./strings";

export type Open = (id: string, messageSeq?: number) => void;

export const stateIcon = {
  working: "Play",
  waiting: "MessageSquare",
  queued: "Clock",
  failed: "X",
  stopped: "Square",
  finished: "CircleCheck",
  idle: "Circle",
  unknown: "Minus",
} as const;
export const progressIcon = { completed: "CircleCheck", failed: "X", active: "ArrowRight", pending: "Circle" };

export const clock = (at: number, t: Strings) => new Date(at).toLocaleTimeString(t.locale, { hour: "2-digit", minute: "2-digit" });
export function when(at: number, t: Strings) {
  const date = new Date(at);
  return (
    (date.toDateString() === new Date().toDateString()
      ? ""
      : date.toLocaleDateString(t.locale, { day: "numeric", month: "short" }) + " ") + clock(at, t)
  );
}
export function span(ms: number, t: Strings) {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  return t.span(Math.floor(minutes / 60), minutes % 60);
}

/** The latest tool: its own description, or the kind of tool when it gave none. */
export function actionText(row: Pick<Entry, "tool" | "action" | "actionFailed">, t: Strings) {
  const text = row.tool === "read" ? `${t.tools.read} ${row.action}`.trim() : row.action || (row.tool && t.tools[row.tool]);
  return text && row.actionFailed ? t.toolFailed(text) : text;
}

export const reasonText = (row: Pick<Entry, "reason">, t: Strings) => row.reason && t.reasons[row.reason];
export const backgroundTasks = (row: Entry, t: Strings) => (row.workflows ? [...row.background, t.workflows(row.workflows)] : row.background);
export const checkName = (check: Pick<Check, "name" | "label">, t: Strings) =>
  check.label ? `${t.ready.labels[check.label]} · ${check.name}` : check.name;

/** The short line of a card and where it comes from: bb's status, the plan, the agent or a tool. */
export function brief(row: Entry, grouped: boolean, t: Strings): { source: string; text: string } {
  const action = actionText(row, t);
  const reason = reasonText(row, t);
  const [background] = backgroundTasks(row, t);
  const agent = row.message ? { source: t.brief.agent, text: row.message } : { source: t.brief.tool, text: action };
  if (row.stale && row.state === "unknown") return { source: "", text: t.brief.unread };
  if (row.deferred) return { source: "", text: t.brief.deferred };
  if (row.state === "unknown") return { source: "", text: t.brief.loading };
  if (grouped && row.state === "failed") return agent;
  if (row.state === "waiting" && row.questions.length)
    return { source: t.brief.questions(row.questions.length), text: row.questions[0] };
  if (row.state === "working") {
    if (row.reason === "background") return { source: t.brief.background, text: background || reason };
    if (row.reason === "stopping") return { source: "", text: reason };
    const current = !row.planOld && row.plan.find((s) => s.status === "active");
    if (current) return { source: t.brief.step, text: current.text };
    if (row.reason === "running") return { source: t.brief.tool, text: action };
    if (background) return { source: t.brief.background, text: background };
  }
  if (reason) return { source: "", text: reason };
  return agent;
}
