import { expect, it } from "vitest";
import { idTime, ID_PATTERN, inWork, isMoving, nextTurn, parseFix, parseRun, runDetailSchema, runState, safeUrl, splitDiff, summarizeFix, summarizeRun, type FixSummary, type RunSummary } from "../model";
import { records, SCENARIOS } from "../scripts/fixtures";

const NOW = Date.parse("2030-05-14T12:00:00Z");
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

it("takes plain ids and refuses anything that could leave the folder", () => {
  for (const id of ["20300514T110003Z", "fix-20300514T110142Z", "fix-1-deploy.log"]) expect(ID_PATTERN.test(id)).toBe(true);
  for (const id of ["", ".", "..", "../x", "a/b", "a\\b", ".hidden", "a b", "a\0", "%2e%2e", "я", "x".repeat(129), "a\n"])
    expect(ID_PATTERN.test(id), JSON.stringify(id)).toBe(false);
});

it("reads the time from an id", () => {
  expect(idTime("20300514T110003Z")).toBe("2030-05-14T11:00:03Z");
  expect(idTime("fix-20300514T110142Z")).toBe("2030-05-14T11:01:42Z");
  expect(idTime("20309999T999999Z")).toBeNull();
  expect(idTime("manual")).toBeNull();
});

it("makes links only of https addresses", () => {
  expect(safeUrl("https://github.com/advisories/GHSA-1")).toBe("https://github.com/advisories/GHSA-1");
  for (const url of ["http://a.example", "javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "https://u:p@a.example", "//a.example", "", null, 5, {}])
    expect(safeUrl(url), String(url)).toBeNull();
});

it("reads a record whose every field is wrong or absent", () => {
  for (const raw of [{}, { targets: 5, findings: "x", news: [], proof: "yes", proofLine: 4, error: "boom", fixIds: ["../x", 4], startedAt: "yesterday", status: 7, messages: [null, 3, {}] }]) {
    const run = parseRun("20300514T110003Z", raw, NOW)!;
    expect(run).toMatchObject({ id: "20300514T110003Z", state: "unknown", startedAt: "2030-05-14T11:00:03Z", targets: [], findings: [], fixIds: [], proof: [], proofLine: "", error: null });
    expect(summarizeRun(run).state).toBe("unknown");
  }
  for (const raw of [null, [], "x", 5]) {
    expect(parseRun("x", raw, NOW)).toBeNull();
    expect(parseFix("x", raw, 0, NOW)).toBeNull();
  }
});

it("keeps an entry of every list even when all its fields are absent", () => {
  const run = parseRun("a", { proof: [{}], targets: [{ checks: [{}] }], sources: [{}], news: { items: [{}] }, findings: [{}], messages: [{}] }, NOW)!;
  expect([run.proof, run.targets, run.targets[0]!.checks, run.sources, run.news.items, run.findings, run.messages].map((each) => each.length)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  const fix = parseFix("a", { changes: [{}], gates: [{}], steps: [{}], commit: {}, approval: {} }, 0, NOW)!;
  expect([fix.changes, fix.gates, fix.steps].map((each) => each.length)).toEqual([1, 1, 1]);
  expect(fix).toMatchObject({ commit: { hash: "", pushed: false }, approval: { required: false, decision: null } });
});

it("keeps unknown values of the enums and drops unknown fields", () => {
  const run = parseRun("a", { status: "ok", verdict: "calm", findings: [{ component: "x", severity: "awful", decision: "pray", url: "javascript:x", extra: 1 }], later: true }, NOW)!;
  expect(run.verdict).toBe("calm");
  expect(run.findings[0]).toMatchObject({ severity: "awful", decision: "pray", url: null, component: "x" });
  expect(run).not.toHaveProperty("later");
  expect(run.findings[0]).not.toHaveProperty("extra");
});

it("bounds long lists and texts, and says how many findings there were", () => {
  const run = parseRun("a", { status: "ok", headline: "я".repeat(9000), findings: Array.from({ length: 1500 }, () => ({ component: "kernel", severity: "low" })) }, NOW)!;
  expect(run.headline.length).toBe(600);
  expect(run.findings.length).toBe(1000);
  expect(run.findingsTotal).toBe(1500);
});

it("gives the same record when its own output is read again", () => {
  for (const scenario of SCENARIOS)
    for (const raw of records(scenario, NOW).runs) {
      const run = parseRun(String(raw.id), raw, NOW)!;
      expect(runDetailSchema.parse(run)).toEqual(run);
    }
});

it("calls a running audit dead after 20 minutes", () => {
  expect(runState({ status: "running", startedAt: ago(19 * 60_000) }, NOW)).toBe("running");
  expect(runState({ status: "running", startedAt: ago(21 * 60_000) }, NOW)).toBe("interrupted");
  expect(runState({ status: "running", startedAt: null }, NOW)).toBe("interrupted");
  expect(runState({ status: "ok", startedAt: null }, NOW)).toBe("ok");
  expect(runState({ status: "paused", startedAt: ago(0) }, NOW)).toBe("unknown");
});

it("counts what failed inside a good audit, and names the check that runs", () => {
  const half = { status: "ok", proof: [{ status: "ok" }, { status: "failed" }], targets: [{ checks: [{ status: "ok" }, { status: "failed" }] }], sources: [{ status: "failed" }, { status: "failed" }], proofLine: "5 из 6" };
  expect(summarizeRun(parseRun("a", half, NOW)!)).toMatchObject({ failedProofs: 1, failedChecks: 1, failedSources: 2, proofLine: "5 из 6", current: "" });
  const going = { status: "running", startedAt: ago(1000), targets: [{ name: "shop", checks: [{ title: "Сервер", status: "ok" }, { title: "Пакеты", status: "running" }] }] };
  expect(summarizeRun(parseRun("a", going, NOW)!)).toMatchObject({ state: "running", current: "shop: Пакеты" });
});

const fix = (status: string, hours: number) => summarizeFix(parseFix("f", { status, title: "t", steps: [{ status: "ok", note: "x" }, { status: "failed", note: "Нет ответа" }] }, NOW - hours * HOUR, NOW)!);

it("tells a fix that moves from one that got stuck, and says why one failed", () => {
  expect([fix("running", 0.5), fix("running", 1.1), fix("done", 0.5)].map((each) => [inWork(each), isMoving(each), each.stalled])).toEqual([[true, true, false], [true, false, true], [false, false, false]]);
  expect(fix("failed", 1).failure).toBe("Нет ответа");
});

it("knows when the clock alone will change the picture", () => {
  const turn = (runs: object[], fixes: FixSummary[] = []) => nextTurn({ runs: runs as RunSummary[], fixes }, NOW);
  expect(turn([{ state: "ok", startedAt: ago(HOUR) }], [fix("done", 0.5)])).toBeNull();
  expect(turn([{ state: "running", startedAt: ago(6 * 60_000) }])).toBe(NOW + 14 * 60_000 + 1);
  expect(turn([], [fix("running", 0.5)])).toBe(NOW + 30 * 60_000 + 1);
});

it("splits a diff into one patch per file", () => {
  const two = "diff --git a/package-lock.json b/package-lock.json\n--- a/package-lock.json\n+++ b/package-lock.json\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/x b/x\n--- a/x\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n";
  expect(splitDiff(two).map(({ path }) => path)).toEqual(["package-lock.json", "x"]);
  expect(splitDiff(two).map(({ patch }) => patch).join("\n")).toBe(two);
  expect(splitDiff("--- a/one\n+++ b/one\n@@ -1 +1 @@\n-a\n+b\n--- a/two\n+++ b/two\n@@ -1 +1 @@\n-a\n+b\n").map(({ path }) => path)).toEqual(["one", "two"]);
  expect(splitDiff("not a diff")).toEqual([{ path: "", patch: "not a diff" }]);
  expect(splitDiff("  \n")).toEqual([]);
});
