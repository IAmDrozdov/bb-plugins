import type { Entry, Evidence, Report, Step } from "./schema";

// A phrase match is a link to a related plan step, never a proof of delivery.

const NEGATION =
  /(?:^|[\s,;:(«"'])(?:не|ни|без|нельзя|запрещено|никогда|никаких|ничего|don't|do not|never|without|not|no)(?=$|[\s,.;:!?)»"'])/i;
const DUTY = /(?:^|[\s,;:(«"'])(?:только|обязательно|должен|должна|должно|нужно|must|only|always)(?=$|[\s,.;:!?)»"'])/i;
const STOP = new Set(
  "чтобы этот этого эту который которая которые также нужно надо если только сделать будет есть with that this from into should make after before when then".split(
    " ",
  ),
);

type Words = { phrase: string; keys: Set<string>; all: Set<string>; important: Set<string> };

function words(text: string): Words {
  const raw = text.slice(0, 600).match(/[\p{L}\p{N}][\p{L}\p{N}_./-]*/gu) ?? [];
  const tokens = raw.map((t) => t.replace(/[./-]+$/, ""));
  const lower = tokens.map((t) => t.toLowerCase());
  // File names, acronyms and numbers name the object: "PDF" and "CSV" must not pair up.
  const keys = new Set(
    tokens.filter((t) => /^[A-Z]{2,}\d*$/.test(t) || (/\p{L}/u.test(t) && /[\d._/]/.test(t)) || /^\d+$/.test(t)).map((t) => t.toLowerCase()),
  );
  const stem = (w: string) => (keys.has(w) ? w : w.length > 5 ? w.slice(0, 5) : w);
  const important = new Set(lower.filter((w) => (w.length >= 4 || keys.has(w)) && !STOP.has(w)).map(stem));
  return { phrase: lower.join(" "), keys, all: new Set(lower), important };
}

export function related(point: string, text: string) {
  const a = words(point);
  const b = words(text);
  if (!a.phrase) return false;
  if (a.phrase === b.phrase) return true;
  for (const key of a.keys) if (!b.all.has(key)) return false;
  const common = [...a.important].filter((w) => b.important.has(w)).length;
  const union = new Set([...a.important, ...b.important]).size;
  return common >= 2 && common / Math.min(a.important.size, b.important.size) >= 0.6 && common / union >= 0.35;
}

export const negated = (text: string) => NEGATION.test(text);

const MARKER = /^(?:[-*•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s*)?/;

/** The text before the first list item: what the request is about. */
export function intro(text: string) {
  const head: string[] = [];
  for (const line of text.slice(0, 6000).split("\n")) {
    if (MARKER.test(line.trim())) break;
    head.push(line);
  }
  const value = head.join(" ").replace(/\s+/g, " ").trim();
  return value.length > 320 ? value.slice(0, 320).trimEnd() + "…" : value;
}

/** List items, or sentences without a list. Constraints written as plain text stay with a list too. */
export function points(text: string) {
  const parts: string[] = [];
  const lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const listed = lines.some((line) => MARKER.test(line));
  for (const line of lines) {
    if (MARKER.test(line)) parts.push(line.replace(MARKER, ""));
    else
      for (const sentence of line.split(/(?<=[.!?;])\s+/))
        if (!listed || NEGATION.test(sentence) || DUTY.test(sentence)) parts.push(sentence);
  }
  return parts.filter((s) => s.length > 1);
}

export type Point = {
  text: string;
  negated: boolean;
  step: Step | null;
  /** Several plan steps look alike, so none is named. */
  ambiguous: boolean;
  files: Evidence["edits"];
};

export function matchRequest(request: string, plan: Step[], facts: Pick<Evidence, "edits">, limit = 10) {
  const parts = points(request);
  const list = parts.slice(0, limit).map((text): Point => {
    const candidates = plan.filter((step) => related(text, step.text));
    const tokens = new Set(text.toLowerCase().split(/[^\p{L}\d_.-]+/u).map((t) => t.replace(/\.+$/, "")));
    const files = facts.edits.filter((edit) => tokens.has(edit.file.toLowerCase()));
    return {
      text,
      negated: negated(text),
      step: candidates.length === 1 ? candidates[0] : null,
      ambiguous: candidates.length > 1,
      files,
    };
  });
  return { points: list, more: parts.length - list.length };
}

export function dependencies(focus: Entry, report: Report) {
  const waits = new Set(focus.waitingFor);
  const children = report.rows.filter((row) => row.parent === focus.id && row.id !== focus.id);
  const active = children.filter(
    (row) => (!row.archived || row.state === "working") && (!["finished", "idle", "stopped", "unknown"].includes(row.state) || row.stale),
  );
  const related = report.rows.filter(
    (r) => r.id !== focus.id && (waits.has(r.id) || r.waitingFor.includes(focus.id) || active.includes(r)),
  );
  const linked = new Set(related.map((row) => row.id));
  const rest = [...waits].filter((id) => !linked.has(id));
  return { related, rest, children };
}

/** Reliability of a plan estimate: a simple rule over the measured step durations. */
export function reliability(estimate: NonNullable<Entry["estimate"]>) {
  return estimate.samples >= 4 && estimate.longest <= 2 * estimate.shortest ? "средняя" : "низкая";
}

export function confidence(row: Entry, report: Report, now: number) {
  if (row.stale || row.partial || report.missing || report.pending) return "Данные неполны. Срок неизвестен.";
  if (row.questions.length || row.state === "waiting") return "Срок зависит от ответа на вопросы.";
  if (row.waitingFor.length || row.state === "queued") return "Срок зависит от ожидания.";
  if (row.state !== "working") return "Нет активного хода для прогноза.";
  if (row.background.length) return "Длительность фоновых задач неизвестна.";
  if (row.planOld) return "План составлен в прошлом ходе. Срок по нему не оценивается.";
  const eta = row.estimate;
  if (!eta || eta.at <= now)
    return row.plan.length ? "Нет устойчивого темпа для оценки срока." : "Агент не сообщил план.";
  const minutes = Math.ceil((eta.at - now) / 60_000);
  return (
    "До конца плана ≈ " +
    minutes +
    " мин. Надёжность " +
    reliability(eta) +
    ". Измерено шагов · " +
    eta.samples +
    (eta.longest > 2 * eta.shortest ? ". Время шагов сильно различается." : ".")
  );
}
