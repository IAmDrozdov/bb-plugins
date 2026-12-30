import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createAdvisor, snapshot, subscriptionEnv, type Advice } from "./advisor";
import { canEstimate, PAUSE_MS, stamp, timeLeft } from "./ai-forecast";
import type { Entry, Evidence, Report } from "./schema";
import { stringsFor } from "./strings";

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
  tool: "command",
  action: "Tests",
  actionFailed: false,
  actionAt: 3000,
  plan: [],
  planAt: null,
  planOld: false,
  questions: [],
  questionsSeq: null,
  estimate: null,
  background: [],
  workflows: 0,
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
  assessment: "No results yet.",
  steps: [{ status: "current" as const, text: "Check" }],
};
const input = { threadId: row.id, start: row.start, working: true };
const signal = new AbortController().signal;
const output = (value: unknown) => JSON.stringify({ structured_output: value });
const en = stringsFor("en");
type Ask = NonNullable<Parameters<typeof createAdvisor>[3]>;
const advisor = (ask: Ask, rows: Entry[] = [row], evidence = facts, language = "en") =>
  createAdvisor(
    async () => ({ ...report, rows }),
    async () => evidence,
    async () => language,
    ask,
  );

beforeEach(() => void vi.useFakeTimers({ now: 1_000_000, toFake: ["Date"] }));
afterEach(() => void vi.useRealTimers());

test("a planless thread shares one call and never sends other threads' text or raw tool output", async () => {
  const ask = vi.fn(async (text: string) => {
    expect(text).not.toMatch(/do not send|\/Users\/me/);
    expect(JSON.parse(text)).toMatchObject({
      task: "Run tests",
      updates: ["Run again"],
      children: { working: 1 },
      elapsedMinutes: 3,
      checks: [{ beforeLatestRequest: true, name: "Tests · npm test", afterEdit: true }],
      edits: [{ file: "test.ts", beforeLatestRequest: false }],
    });
    return output(answer);
  });
  const child = { ...row, parent: row.id, id: "child", message: "do not send" };
  const source = { at: 2000, anchor: 1, nested: false };
  const check = {
    ...source,
    seq: 3,
    name: "npm test",
    label: "tests" as const,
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
  const advise = advisor(ask, [row, child], evidence);
  const results = await Promise.all([advise(input, signal), advise(input, signal)]);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(results[0]).toEqual({ advice: { ...answer, at: report.at, limited: false } });
  expect(results[1]).toEqual(results[0]);
});

test("a different turn or a change of activity does not start an inference", async () => {
  const ask = vi.fn(async () => output(answer));
  const advise = advisor(ask);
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
    { workflows: 1 },
    { reason: "stopping" as const },
    { end: 10 },
    { state: "finished" as const },
    { estimate: { at: 10, samples: 2, shortest: 1, longest: 2 } },
  ];
  for (const fields of blocked) expect(canEstimate({ ...row, ...fields })).toBe(false);
  const advise = advisor(async () => output(answer), [{ ...row, waitingFor: ["child"] }], { ...facts, incomplete: true });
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
  const advise = advisor(ask);
  const later = () => {
    vi.advanceTimersByTime(PAUSE_MS);
    return advise(input, signal);
  };
  for (let i = 0; i < 2; i++) expect(await later()).toEqual({ error: "invalid" });
  expect(await later()).toMatchObject({ advice: { range: null } });
  expect(await later()).toMatchObject({ advice: { range: answer.range } });
});

test("cancellation stops before disclosure and process errors never expose the prompt", async () => {
  const ask = vi
    .fn(async () => output(answer))
    .mockRejectedValueOnce(Object.assign(new Error("local path"), { code: "ENOENT" }))
    .mockRejectedValueOnce(new Error("private response"));
  const advise = advisor(ask);
  expect(await advise(input, AbortSignal.abort())).toEqual({ error: "timeout" });
  expect(ask).not.toHaveBeenCalled();
  expect(await advise(input, signal)).toEqual({ error: "missing" });
  expect(await advise(input, signal)).toEqual({ error: "failed" });
});

test("new activity is not a new task; a stale estimate never counts down to zero", () => {
  expect(stamp({ ...row, last: row.last + 5000 })).toBe(stamp(row));
  expect(stamp({ ...row, message: "New result" })).not.toBe(stamp(row));
  const advice: Advice = { ...answer, at: report.at, limited: false };
  expect(timeLeft(advice, report.at + 60000, en)).toBe("≈ 1–3 min");
  expect(timeLeft(advice, report.at + 60000, stringsFor("ru"))).toBe("≈ 1–3 мин");
  expect(timeLeft(advice, report.at + 120000, en)).toBe("up to 2 min");
  expect(timeLeft(advice, report.at + 240000, en)).toBeNull();
});

test("large input is bounded before redaction", () => {
  const huge = "a".repeat(400000);
  const data = snapshot(
    { ...row, message: "password: hunter2" },
    { ...facts, initial: { ...initial, text: huge } },
    report,
    en,
  );
  expect(data.limited).toBe(true);
  expect(data.task.length).toBeLessThanOrEqual(1200);
  expect(data.message).toBe("password: …");
});

test("a request that holds a secret reaches Claude without the value", () => {
  const text = "Add a token refresh.\nThe stand has password: abc123 for now.\nThen check the form.";
  const { task } = snapshot(row, { ...facts, initial: { ...initial, text } }, report, en);
  expect(task).toBe("Add a token refresh. The stand has password: …. Then check the form.");
});

test("one thread waits two minutes between estimates, whoever calls, and is told how long", async () => {
  const ask = vi.fn(async () => output(answer));
  const other = { ...row, id: "other" };
  const advise = advisor(ask, [row, other]);
  expect(await advise(input, signal)).toHaveProperty("advice");
  vi.advanceTimersByTime(30_500);
  expect(await advise(input, signal)).toEqual({ wait: 90 });
  // Another turn of the same thread waits as well; another thread does not.
  expect(await advise({ ...input, start: 5 }, signal)).toEqual({ wait: 90 });
  expect(await advise({ ...input, threadId: "other" }, signal)).toHaveProperty("advice");
  expect(ask).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(PAUSE_MS - 30_500);
  expect(await advise(input, signal)).toHaveProperty("advice");
});

test("a failed answer used the limit, so it starts the pause; a missing Claude Code did not", async () => {
  const ask = vi
    .fn(async () => output(answer))
    .mockRejectedValueOnce(Object.assign(new Error("no file"), { code: "ENOENT" }))
    .mockRejectedValueOnce(new Error("limit reached"));
  const advise = advisor(ask);
  expect(await advise(input, signal)).toEqual({ error: "missing" });
  expect(await advise(input, signal)).toEqual({ error: "failed" });
  expect(await advise(input, signal)).toEqual({ wait: 120 });
  expect(ask).toHaveBeenCalledTimes(2);
});

test("two turns of one thread that read at the same time start Claude once", async () => {
  const ask = vi.fn(async () => output(answer));
  let turn = 0;
  const advise = createAdvisor(
    async () => ({ ...report, rows: [{ ...row, start: ++turn }] }),
    async () => facts,
    async () => "en",
    ask,
  );
  const results = await Promise.all([advise({ ...input, start: 1 }, signal), advise({ ...input, start: 2 }, signal)]);
  expect(results.filter((r) => "advice" in r)).toHaveLength(1);
  expect(results).toContainEqual({ wait: 120 });
  expect(ask).toHaveBeenCalledTimes(1);
});

test("the prompt and the words in the data follow the language", async () => {
  const ask = vi.fn<Ask>(async () => output(answer));
  const quiet = { ...row, action: "", actionFailed: true };
  await advisor(ask, [quiet])(input, signal);
  await advisor(ask, [quiet], facts, "ru")(input, signal);
  const [english, russian] = ask.mock.calls;
  expect(english[2]).toContain("Answer only in English");
  expect(JSON.parse(english[0]).action).toBe("Terminal command · failed");
  expect(russian[2]).toContain("Ответ только по-русски");
  expect(JSON.parse(russian[0]).action).toBe("Команда в терминале · ошибка");
});

test("keys that would be billed do not reach Claude Code, the rest of the environment does", () => {
  const kept = { PATH: "/bin", HOME: "/Users/me", HTTPS_PROXY: "http://proxy", CLAUDE_CODE_OAUTH_TOKEN: "made-up", CLAUDE_CONFIG_DIR: "/Users/me/.claude" };
  const billed = ["ANTHROPIC_API_KEY", "anthropic_api_key", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY", "AWS_BEARER_TOKEN_BEDROCK"];
  expect(subscriptionEnv({ ...kept, ...Object.fromEntries(billed.map((name) => [name, "made-up"])) })).toEqual(kept);
});
