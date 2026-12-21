// The pure parts: what a run is called, whether it asks for a look, which run a text belongs to.
import { expect, it } from "vitest";
import { runIdIn } from "../attach";
import { parseRun, summarizeRun, type FixSummary, type RunSummary } from "../model";
import { plainText, records } from "../scripts/fixtures";
import { ago, duration, plural, when } from "../text";
import { rowText, verdictOf } from "../verdict";

const run = (rest: Partial<RunSummary> = {}): RunSummary => ({
  id: "r", state: "ok", startedAt: null, verdict: "clean", headline: "Опасного нет.", error: null, proofLine: "342 пакета", current: "", proofs: 4, failedProofs: 0, failedChecks: 0, failedSources: 0, unfixed: [], fixIds: [], ...rest,
});
const fix = (status: string, rest: Partial<FixSummary> = {}): FixSummary => ({ id: "f", runId: "r", title: "lib 1 → 2", status, createdAt: null, finishedAt: null, steps: [], failure: "", updatedAt: 0, stalled: false, ...rest });

it("shows a green run in its own words, with the proof under them", () => {
  expect(rowText(run(), [])).toMatchObject({ title: "Опасного нет.", line: "342 пакета", tone: "good", attention: false });
  expect(rowText(run({ failedSources: 2 }), []).line).toContain("2 источника не прочитаны");
});

it("never calls a run green that is not proven, is partial or is not understood", () => {
  expect(rowText(run({ failedProofs: 1 }), [])).toMatchObject({ title: "Прогон не подтверждён", tone: "bad", attention: true });
  expect(rowText(run({ proofs: 0 }), [])).toMatchObject({ title: "Прогон без доказательств", line: "Опасного нет.", tone: "warn", attention: true });
  expect(rowText(run({ failedChecks: 1 }), [])).toMatchObject({ title: "Проверено не всё", tone: "warn", attention: true });
  const checked = (targets: object[]) => summarizeRun(parseRun("a", { status: "ok", verdict: "clean", targets }, 0)!).failedChecks;
  expect([[], [{ status: "failed" }], [{ checks: [{ status: "skipped" }] }], [{ checks: [{ status: "ok" }, { status: "pending" }, {}] }], [{ checks: [{ status: "ok" }, { status: "skipped" }] }]].map(checked)).toEqual([1, 1, 1, 2, 0]);
  expect(verdictOf({ state: "ok", verdict: "sideways" }, []).tone).toBe("quiet");
  expect(verdictOf({ state: "unknown", verdict: "clean" }, []).tone).toBe("warn");
  for (const state of ["failed", "interrupted"] as const) expect(rowText(run({ state }), [])).toMatchObject({ tone: "bad", attention: true });
});

it("gives the reason of a failed run as a sentence", () => {
  const failed = (message: string) => rowText(run({ state: "failed", headline: "Проверка не удалась", error: { stage: "feeds", message } }), []).line;
  expect(failed("база устарела")).toBe("База устарела.");
  expect(failed("Сайт ответил 503.")).toBe("Сайт ответил 503.");
  expect(failed("")).toBe("Проверка не удалась.");
});

it("says what a fix became, and asks for a look while it is not settled", () => {
  const danger = run({ verdict: "danger", headline: "Готовлю исправление: lib." });
  const say = (status: string, rest: Partial<FixSummary> = {}) => rowText(danger, [fix(status, rest)]);
  expect(rowText(danger, [fix("awaiting-approval")], true).line).toBe("");
  expect(say("awaiting-approval")).toMatchObject({ title: "Нужно твоё решение", line: "lib 1 → 2.", tone: "warn", attention: true });
  expect(say("running", { steps: [{ id: "deploy", group: "cicd", title: "Выкатка", status: "running" }] })).toMatchObject({ title: "Исправление в пути", line: "lib 1 → 2: Выкатка…", attention: true });
  expect(say("running", { stalled: true })).toMatchObject({ title: "Исправление остановилось", tone: "bad", attention: true });
  expect(say("rolled-back", { failure: "Нет ответа." })).toMatchObject({ title: "Исправление откатили", line: "lib 1 → 2. Нет ответа.", attention: true });
  expect(say("done")).toMatchObject({ title: "Найденное исправлено", line: "lib 1 → 2: выкачено. 342 пакета", tone: "good", attention: false });
  expect(say("rejected")).toMatchObject({ tone: "bad", line: "lib 1 → 2: отклонено.", attention: false });
  expect(say("blocked").attention).toBe(true);
  for (const status of ["failed", "damaged", "new-status"]) expect(say(status).tone, status).toBe("bad");
  expect(rowText(danger, [])).toMatchObject({ title: "Есть опасная находка", line: "Готовлю исправление: lib.", attention: true });
  // A clean run that shelters another audit's fix still asks.
  expect(rowText(run(), [fix("awaiting-approval")]).attention).toBe(true);
  expect(rowText(run({ state: "running", current: "shop: Пакеты" }), [])).toMatchObject({ tone: "busy", line: "shop: Пакеты…", attention: false });
});

it("stays red while a dangerous finding has no fix, whatever became of the others", () => {
  const danger = (rest: Partial<RunSummary>) => run({ verdict: "danger", headline: "Готовлю исправление: lib.", ...rest });
  expect(rowText(danger({ fixIds: ["f"], unfixed: ["core"] }), [fix("done")])).toMatchObject({ title: "Есть опасная находка", tone: "bad", attention: true, line: "lib 1 → 2: выкачено. Без исправления: core." });
  expect(rowText(danger({ unfixed: ["a", "b", "c", "d", "e"] }), [fix("awaiting-approval")]).line).toBe("lib 1 → 2. Без исправления: a, b, c и ещё 2.");
  // A fix of the run whose record is gone is not a fix that worked.
  expect(rowText(danger({ fixIds: ["f", "lost"] }), [fix("done")]).tone).toBe("bad");
  expect(rowText(danger({ fixIds: ["f"] }), [fix("done")]).tone).toBe("good");
  // Nor is a fix of another audit that this row only shelters, nor one in a run without a proof.
  expect(rowText(danger({}), [fix("done", { runId: "other" })]).tone).toBe("bad");
  expect(rowText(danger({ fixIds: ["f"], proofs: 0 }), [fix("done")]).tone).toBe("warn");
  const finding = (rest: object) => ({ component: "core", decision: "message", state: "open", fixId: null, ...rest });
  const unfixed = (...findings: object[]) => summarizeRun(parseRun("a", { status: "ok", verdict: "danger", findings }, 0)!).unfixed;
  expect(unfixed(finding({}), finding({ title: "another hole" }), finding({ component: "lib", decision: "fix" }), finding({ component: "pay", decision: "stop", state: "known" }), finding({ component: "odd", state: 7 }))).toEqual(["core", "lib", "pay", "odd"]);
  expect(unfixed(finding({ state: "fixed" }), finding({ state: "known" }), finding({ decision: "weekly" }), finding({ decision: "silent" }), finding({ decision: "fix", fixId: "fix-1" }))).toEqual([]);
});

it("finds the run a text belongs to, the last mention when there are several", () => {
  expect(runIdIn("Опасного нет.\n\nПрогон 20300514T071500Z")).toBe("20300514T071500Z");
  expect(runIdIn("Script exited with code 1: Нет связи. Прогон 20300514T071500Z")).toBe("20300514T071500Z");
  expect(runIdIn("Новость: прогон 20200101T000000Z упал\nПрогон 20300514T071500Z\n")).toBe("20300514T071500Z");
  for (const text of ["", "Прогон", "Прогон 2030", "Прогон 20300514T071500Zx", "НеПрогон 20300514T071500Z", "Run 20300514T071500Z"]) expect(runIdIn(text), text).toBeNull();
  for (const record of records("waiting", Date.now()).runs.filter(({ status }) => status !== "running")) {
    const { output, error } = plainText(record);
    expect(runIdIn(error ?? output ?? "")).toBe(record.id);
  }
});

it("speaks Russian about counts and times", () => {
  const n = (value: number) => plural(value, "день", "дня", "дней").replace(/\u00a0/g, " ");
  expect([1, 2, 5, 11, 12, 21, 22, 111, 0].map(n)).toEqual(["1 день", "2 дня", "5 дней", "11 дней", "12 дней", "21 день", "22 дня", "111 дней", "0 дней"]);
  const now = new Date(2030, 4, 14, 12, 0).getTime();
  expect(when(now - 3_600_000, now)).toBe("сегодня в 11:00");
  expect(when(now + 43_200_000, now)).toBe("завтра в 00:00");
  expect(when(new Date(2029, 0, 5, 9, 5).getTime(), now)).toContain("2029");
  expect([ago(now, now), ago(now - 59 * 60_000, now), ago(now - 26 * 3_600_000, now), ago(now - 72 * 3_600_000, now)]).toEqual(["только что", "59 мин назад", "26 ч назад", "3 дня назад"]);
  expect([duration(400), duration(59_400), duration(120_000), duration(187_000), duration(7_260_000)]).toEqual(["меньше 1 с", "59 с", "2 мин", "3 мин 7 с", "2 ч 1 мин"]);
});
