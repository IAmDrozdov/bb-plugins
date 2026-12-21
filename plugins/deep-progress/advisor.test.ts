import { expect, test, vi } from "vitest";
import { createAdvisor, snapshot, type Advice } from "./advisor";
import { canEstimate, stamp, timeLeft } from "./ai-forecast";
import type { Entry, Evidence, Report } from "./schema";

const row: Entry = {
  id: "task",
  parent: null,
  title: "Run checks",
  archived: false,
  hidden: false,
  state: "working",
  reason: "",
  start: 1000,
  end: null,
  workStart: 1000,
  turnBy: "task",
  last: 3000,
  message: "Testing",
  messageAt: 2000,
  messageSeq: 4,
  action: "Tests",
  actionAt: 3000,
  plan: [],
  planAt: null,
  planOld: false,
  questions: [],
  questionsSeq: null,
  estimate: null,
  background: [],
  waitingFor: [],
  stale: false,
  partial: false,
  deferred: false,
};
const report: Report = { at: 181000, rows: [row], missing: 0, pending: 0 };
const initial = { text: "Run tests", by: "user" as const, at: 1000, seq: 1, cut: false, queued: false };
const facts: Evidence = {
  id: row.id,
  at: report.at,
  initial,
  requests: [],
  edits: [],
  checks: [],
  reply: null,
  questions: null,
  scanned: { count: 1, complete: true },
  from: null,
  limited: false,
  incomplete: false,
};
const answer = {
  range: { min: 2, max: 4 },
  confidence: "medium" as const,
  assessment: "Нет итогов.",
  steps: [{ status: "current" as const, text: "Проверка" }],
};
const input = { threadId: row.id, start: row.start, working: true };
const signal = new AbortController().signal;
const output = (value: unknown) => JSON.stringify({ structured_output: value });

test("a planless thread shares one call and never sends other threads' text or raw tool output", async () => {
  const ask = vi.fn(async (text: string) => {
    expect(text).not.toMatch(/do not send|\/Users\/me/);
    expect(JSON.parse(text)).toMatchObject({
      task: "Run tests",
      updates: ["Run again"],
      children: { working: 1 },
      elapsedMinutes: 3,
      checks: [{ beforeLatestRequest: true, name: "test", afterEdit: true }],
      edits: [{ file: "test.ts", beforeLatestRequest: false }],
    });
    return output(answer);
  });
  const child = { ...row, parent: row.id, id: "child", message: "do not send" };
  const source = { at: 2000, anchor: 1, nested: false };
  const check = {
    ...source,
    seq: 3,
    name: "test",
    afterEdit: true,
    output: "do not send",
    result: "ok" as const,
    basis: "exit" as const,
    code: 0,
    passed: null,
    failed: null,
    part: false,
    piped: false,
    afterCommand: false,
  };
  const evidence: Evidence = {
    ...facts,
    requests: [
      { ...initial, text: "do not send", queued: true },
      { ...initial, text: "Run again", seq: 5 },
    ],
    checks: [check],
    edits: [{ ...source, seq: 7, file: "/Users/me/test.ts", kind: "update", failed: false }],
  };
  const advise = createAdvisor(
    async () => ({ ...report, rows: [row, child] }),
    async () => evidence,
    ask,
  );
  const results = await Promise.all([advise(input, signal), advise(input, signal)]);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(results[0]).toEqual({ advice: { ...answer, at: report.at, limited: false } });
  expect(results[1]).toEqual(results[0]);
});

test("a different turn or a change of activity does not start an inference", async () => {
  const ask = vi.fn(async () => output(answer));
  const advise = createAdvisor(
    async () => report,
    async () => facts,
    ask,
  );
  expect(await advise({ ...input, start: 10 }, signal)).toEqual({ error: "changed" });
  expect(await advise({ ...input, working: false }, signal)).toEqual({ error: "changed" });
  expect(ask).not.toHaveBeenCalled();
});

test("only active unblocked tasks without measured forecasts can use a model range", async () => {
  const blocked = [
    { waitingFor: ["child"] },
    { questions: ["Choose"] },
    { stale: true },
    { background: ["build"] },
    { end: 10 },
    { state: "finished" as const },
    { estimate: { at: 10, samples: 2, shortest: 1, longest: 2 } },
  ];
  for (const fields of blocked) expect(canEstimate({ ...row, ...fields })).toBe(false);
  const advise = createAdvisor(
    async () => ({ ...report, rows: [{ ...row, waitingFor: ["child"] }] }),
    async () => ({ ...facts, incomplete: true }),
    async () => output(answer),
  );
  expect(await advise(input, signal)).toMatchObject({
    advice: { range: null, confidence: "low", limited: true },
  });
});

test("rejects malformed replies, hides inverted ranges and lets a later attempt succeed", async () => {
  const ask = vi
    .fn(async () => output(answer))
    .mockResolvedValueOnce("not JSON")
    .mockResolvedValueOnce(output({ ...answer, range: { min: -1, max: 5 } }))
    .mockResolvedValueOnce(output({ ...answer, range: { min: 6, max: 5 } }));
  const advise = createAdvisor(
    async () => report,
    async () => facts,
    ask,
  );
  for (let i = 0; i < 2; i++) expect(await advise(input, signal)).toEqual({ error: "invalid" });
  expect(await advise(input, signal)).toMatchObject({ advice: { range: null } });
  expect(await advise(input, signal)).toMatchObject({ advice: { range: answer.range } });
});

test("cancellation stops before disclosure and process errors never expose the prompt", async () => {
  const ask = vi
    .fn(async () => output(answer))
    .mockRejectedValueOnce(Object.assign(new Error("local path"), { code: "ENOENT" }))
    .mockRejectedValueOnce(new Error("private response"));
  const advise = createAdvisor(
    async () => report,
    async () => facts,
    ask,
  );
  expect(await advise(input, AbortSignal.abort())).toEqual({ error: "timeout" });
  expect(ask).not.toHaveBeenCalled();
  expect(await advise(input, signal)).toEqual({ error: "missing" });
  expect(await advise(input, signal)).toEqual({ error: "failed" });
});

test("new activity is not a new task; a stale estimate never counts down to zero", () => {
  expect(stamp({ ...row, last: row.last + 5000 })).toBe(stamp(row));
  expect(stamp({ ...row, message: "New result" })).not.toBe(stamp(row));
  const advice: Advice = { ...answer, at: report.at, limited: false };
  expect(timeLeft(advice, report.at + 60000)).toBe("≈ 1–3 мин");
  expect(timeLeft(advice, report.at + 120000)).toBe("до 2 мин");
  expect(timeLeft(advice, report.at + 240000)).toBeNull();
});

test("large input is bounded before redaction", () => {
  const huge = "a".repeat(400000);
  const data = snapshot(
    { ...row, message: "password: not for the model" },
    { ...facts, initial: { ...initial, text: huge } },
    report,
  );
  expect(data.limited).toBe(true);
  expect(data.task.length).toBeLessThanOrEqual(1200);
  expect(data.message).not.toContain("not for the model");
});
