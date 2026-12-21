// What an audit means right now: its own verdict, softened or sharpened by what became of its fixes.
import { isMoving, isWaiting, type FixSummary, type RunSummary } from "./model";
import { FIX_STATUSES, label, plural, sentence } from "./text";
import type { Tone } from "./ui";

export interface Verdict {
  title: string;
  tone: Tone;
  icon: string;
  spin: boolean;
}

/** The two lines of a closed run, and whether it should be open from the start. */
export interface RowText extends Verdict {
  line: string;
  attention: boolean;
}

type Judged = Pick<RunSummary, "state" | "verdict"> & Partial<RunSummary>;
type JudgedFix = Pick<FixSummary, "status"> & Partial<FixSummary>;

/** Every dangerous finding has a fix of this very run, and all of them ended in one of these ways. */
function allFixed({ id, unfixed = [], fixIds = [] }: Judged, fixes: readonly JudgedFix[], ways: readonly string[]): boolean {
  const own = fixes.filter((fix) => fix.runId === id || fixIds.includes(fix.id ?? ""));
  return own.length > 0 && own.every((fix) => ways.includes(fix.status)) && unfixed.length === 0 && fixIds.every((wanted) => own.some((fix) => fix.id === wanted));
}

export function verdictOf(run: Judged, fixes: readonly JudgedFix[]): Verdict {
  const say = (title: string, tone: Tone, icon: string, spin = false): Verdict => ({ title, tone, icon, spin });
  switch (run.state) {
    case "running":
      return say("Идёт проверка", "busy", "Loading", true);
    case "failed":
      return say("Проверка не удалась", "bad", "CircleX");
    case "interrupted":
      return say("Проверка оборвалась", "bad", "AlertCircle");
    case "unknown":
      return say("Непонятное состояние", "warn", "CircleQuestion");
    case "ok":
  }
  // A fix on its way says more than the audit's own verdict.
  if (fixes.some(isWaiting)) return say("Нужно твоё решение", "warn", "AlertTriangle");
  if (fixes.some((fix) => fix.stalled)) return say("Исправление остановилось", "bad", "AlertTriangle");
  if (fixes.some(isMoving)) return say("Исправление в пути", "busy", "Loading", true);
  if (fixes.some((fix) => fix.status === "rolled-back")) return say("Исправление откатили", "bad", "AlertTriangle");
  if (fixes.some((fix) => fix.status === "failed")) return say("Исправление не удалось", "bad", "AlertTriangle");
  // Nothing is green without a proof, or when a part was not checked.
  const green = (title: string) => {
    if ((run.failedProofs ?? 0) > 0) return say("Прогон не подтверждён", "bad", "AlertTriangle");
    if (run.proofs === 0) return say("Прогон без доказательств", "warn", "AlertTriangle");
    if ((run.failedChecks ?? 0) > 0) return say("Проверено не всё", "warn", "AlertTriangle");
    return say(title, "good", "CircleCheck");
  };
  if (run.verdict === "clean") return green("Всё в порядке");
  if (run.verdict === "notice") return green("Опасного нет");
  if (run.verdict !== "danger") return say("Проверка закончена", "quiet", "CircleCheck");
  if (allFixed(run, fixes, ["done"])) return green("Найденное исправлено");
  return say("Есть опасная находка", "bad", "AlertTriangle");
}

const CLOSED = ["done", "rejected", "expired"];

export function rowText(run: RunSummary, fixes: readonly FixSummary[], expanded = false): RowText {
  const verdict = verdictOf(run, fixes);
  const say = (attention: boolean, ...parts: (string | null | undefined)[]): RowText => ({ ...verdict, attention, line: parts.filter(Boolean).join(" ") });
  if (run.state === "running") return say(fixes.some(isWaiting), run.current === "" ? "Готовлюсь к первой проверке…" : `${run.current}…`);
  if (run.state === "interrupted") return say(true, "Запись не закончена и больше не меняется.");
  if (run.state === "failed") return say(true, sentence(run.error?.message || run.headline));
  if (run.state === "unknown") return say(true, run.headline);

  const left = run.unfixed.length > 3 ? `${run.unfixed.slice(0, 3).join(", ")} и ещё ${run.unfixed.length - 3}` : run.unfixed.join(", ");
  const unfixed = left === "" ? "" : `Без исправления: ${left}.`;
  const waiting = fixes.filter(isWaiting);
  if (waiting.length > 1) return say(true, `${plural(waiting.length, "исправление", "исправления", "исправлений")}.`, unfixed);
  if (waiting.length === 1) return say(true, expanded ? "" : waiting[0]!.title.replace(/([^.!?])$/, "$1."), unfixed);
  const stalled = fixes.find((fix) => fix.stalled);
  if (stalled !== undefined) return say(true, `${stalled.title}: запись больше не меняется.`);
  const moving = fixes.find(isMoving);
  if (moving !== undefined) {
    const step = moving.steps.find((each) => each.status === "running");
    return say(true, step === undefined ? `${moving.title}.` : `${moving.title}: ${step.title}…`);
  }
  const broken = fixes.find((fix) => fix.status === "rolled-back") ?? fixes.find((fix) => fix.status === "failed");
  if (broken !== undefined) return say(true, broken.failure === "" ? `${broken.title}.` : `${broken.title}. ${broken.failure}`);

  const became = fixes.map((fix) => `${fix.title}: ${label(FIX_STATUSES, fix.status).toLowerCase()}`).join(", ");
  const unread = run.failedSources === 0 ? "" : `${plural(run.failedSources, "источник не прочитан", "источника не прочитаны", "источников не прочитаны")}.`;
  if (verdict.tone !== "good") {
    const settled = verdict.tone === "bad" && run.verdict === "danger" && allFixed(run, fixes, CLOSED);
    return say(verdict.tone !== "quiet" && !settled, ...(became === "" ? [run.headline] : [`${became}.`, unfixed]), unread);
  }
  // A good end, and under it the proof that the run was real.
  if (became !== "") return say(false, `${became}.`, run.proofLine, unread);
  return { ...say(false, run.proofLine, unread), title: run.headline || verdict.title };
}
