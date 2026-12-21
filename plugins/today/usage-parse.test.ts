import { expect, it } from "vitest";
import { claudeWeighted, parseLines, relevantLines } from "./usage-parse";

const SID = "11111111-1111-4111-8111-111111111111";
const at = (minute: number) => new Date(Date.UTC(2026, 11, 15, 10, minute)).toISOString();
const HOUR = Math.floor(Date.UTC(2026, 11, 15, 10) / 3_600_000);

const claude = (requestId: string, minute: number, usage: Record<string, number>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "assistant",
    sessionId: SID,
    requestId,
    timestamp: at(minute),
    message: { model: "claude-opus-5-5", usage },
    ...extra,
  });

it("counts a Claude response once across its content blocks, and only what grew", () => {
  const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 };
  const first = parseLines([claude("r1", 1, usage), claude("r1", 1, usage)], "claude-code", SID, {});
  expect(first.hours).toEqual([{ hour: HOUR, tokens: 135, weighted: claudeWeighted("claude-opus-5-5", usage), read: 100, written: 35, messages: 0 }]);

  // The next read starts inside the same response: its repeated block adds nothing, a larger one adds the delta.
  const grown = { ...usage, output_tokens: 8 };
  const next = parseLines([claude("r1", 2, usage), claude("r1", 2, grown), claude("r2", 3, usage)], "claude-code", SID, first.carry);
  expect(next.hours).toEqual([{ hour: HOUR, tokens: 3 + 135, weighted: expect.any(Number), read: 100, written: 38, messages: 0 }]);
  // A second account's logs are Claude Code logs too.
  expect(parseLines([claude("r1", 1, usage), claude("r1", 1, usage)], "claude-second", SID, {}).hours).toEqual(first.hours);
});

it("skips synthetic responses, lines copied from another session and malformed lines", () => {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const chunk = parseLines(
    [
      claude("a", 1, usage, { message: { model: "<synthetic>", usage } }),
      claude("b", 1, usage, { sessionId: "22222222-2222-4222-8222-222222222222" }),
      "{not json",
      claude("c", 1, usage),
    ],
    "claude-code",
    SID,
    {},
  );
  expect(chunk.hours.map((hour) => hour.tokens)).toEqual([2]);
});

it("keeps the last AI title and the user's custom title of a Claude session", () => {
  const chunk = parseLines(
    [
      JSON.stringify({ type: "ai-title", aiTitle: "Первое" }),
      JSON.stringify({ type: "ai-title", aiTitle: "Второе" }),
      JSON.stringify({ type: "custom-title", customTitle: "Моё" }),
    ],
    "claude-code",
    SID,
    {},
  );
  expect([chunk.aiTitle, chunk.customTitle]).toEqual(["Второе", "Моё"]);
});

const record = (minute: number, total: number) =>
  JSON.stringify({
    type: "token_usage_record",
    timestamp: at(minute),
    payload: { thread_id: SID, usage: { input_tokens: total - 10, cached_input_tokens: 0, output_tokens: 10, total_tokens: total } },
  });
const legacy = (minute: number, last: number, cumulative: number) =>
  JSON.stringify({
    type: "event_msg",
    timestamp: at(minute),
    payload: {
      type: "token_count",
      info: { total_token_usage: { total_tokens: cumulative }, last_token_usage: { input_tokens: last, total_tokens: last } },
    },
  });

it("counts Codex per-response records and ignores the duplicate token_count events beside them", () => {
  const chunk = parseLines([record(1, 100), legacy(1, 100, 100), record(2, 50), legacy(2, 50, 150)], "codex", SID, {});
  expect(chunk.hours.map((hour) => hour.tokens)).toEqual([150]);
  expect(chunk.carry.records).toBe(true);
});

it("counts old Codex logs by token_count events, once per cumulative total", () => {
  const first = parseLines([legacy(1, 40, 40), legacy(1, 40, 40), legacy(2, 60, 100)], "codex", SID, {});
  expect(first.hours.map((hour) => hour.tokens)).toEqual([100]);
  const next = parseLines([legacy(3, 60, 100), legacy(4, 5, 105)], "codex", SID, first.carry);
  expect(next.hours.map((hour) => hour.tokens)).toEqual([5]);
});

it("returns only complete lines that may carry counters, and how far they reach", () => {
  const text = `{"type":"user","content":[{"type":"tool_result"}]}\n{"usage":1}\n{"ai-title":2}\n{"usage":"partial`;
  const { lines, consumed } = relevantLines(Buffer.from(text));
  expect(lines).toEqual(['{"usage":1}', '{"ai-title":2}']);
  expect(consumed).toBe(text.lastIndexOf("\n") + 1);
});

it("keeps the latest weekly limit reading Codex logs beside its counts", () => {
  const withLimit = (minute: number, used: number) =>
    JSON.stringify({
      type: "event_msg",
      timestamp: at(minute),
      payload: {
        type: "token_count",
        info: { total_token_usage: { total_tokens: minute }, last_token_usage: { total_tokens: 1 } },
        rate_limits: {
          primary: { used_percent: 90, window_minutes: 300, resets_at: 1 },
          secondary: { used_percent: used, window_minutes: 10080, resets_at: 1_798_000_000 },
        },
      },
    });
  const chunk = parseLines([record(1, 10), withLimit(1, 31), withLimit(2, 32)], "codex", SID, {});
  expect(chunk.limit).toEqual({ at: Date.parse(at(2)), usedPercent: 32, resetsAt: 1_798_000_000_000 });
  // The duplicate events still carry the reading, but not the tokens.
  expect(chunk.hours.map((hour) => hour.tokens)).toEqual([10]);
});

it("counts what the user did, not what agents, scripts and the CLI wrote in the user's place", () => {
  const line = (type: string, extra: Record<string, unknown>) => JSON.stringify({ type, sessionId: SID, timestamp: at(1), entrypoint: "sdk-cli", ...extra });
  const user = (content: unknown, extra: Record<string, unknown> = {}) => line("user", { message: { content }, ...extra });
  const queued = (prompt: unknown, extra: Record<string, unknown> = {}) =>
    line("attachment", { attachment: { type: "queued_command", commandMode: "prompt", prompt, ...extra } });
  const human = { origin: { kind: "human" } };
  const result = [{ type: "tool_result", content: "ok" }];
  const count = (lines: string[]) => parseLines(lines, "claude-code", SID, {}).hours.reduce((sum, hour) => sum + hour.messages, 0);
  const typed = [
    user("привет"),
    user([{ type: "text", text: "и ещё" }]),
    user("<command-message>x</command-message>", human),
    user("из VS Code", { ...human, entrypoint: "claude-vscode" }),
    user("<pasted_content>log</pasted_content>"),
    user(result, { toolUseResult: { questions: [], answers: { "Какой?": "Первый", "Когда?": "Сейчас" } } }),
    queued("вдогонку"),
    queued([{ type: "text", text: "вдогонку" }], human),
  ];
  const written = [
    user(result),
    user(result, { toolUseResult: { questions: [], answers: {} } }),
    user("<task-notification>", { origin: { kind: "task-notification" } }),
    user("[bb system] thread ended"),
    user("[bb message from thread:thr_1]\n\nhi"),
    user("[Request interrupted by user]"),
    user("Reply with OK", { entrypoint: "sdk-py" }),
    user("note", { isMeta: true }),
    user("summary", { isCompactSummary: true }),
    user("do this", { isSidechain: true }),
    user("copied", { sessionId: "22222222-2222-4222-8222-222222222222" }),
    queued("<agent-message>", { origin: { kind: "peer" } }),
    queued("[bb message from thread:thr_1]"),
    queued("<task-notification>", { commandMode: "task-notification" }),
  ];
  // History the log repeats is not a second message.
  expect(count([user("раз"), user("раз")])).toBe(1);
  expect(typed.map((one) => count([one]))).toEqual(typed.map(() => 1));
  expect(written.map((one) => count([one]))).toEqual(written.map(() => 0));
  expect(relevantLines(Buffer.from([...typed, ""].join("\n"))).lines).toEqual(typed);
});

it("splits Codex tokens into cached and the rest, and counts only what the user wrote", () => {
  const line = JSON.stringify({
    type: "token_usage_record",
    timestamp: at(1),
    payload: { thread_id: SID, usage: { input_tokens: 90, cached_input_tokens: 80, output_tokens: 10, total_tokens: 100 } },
  });
  const user = (text: string) =>
    JSON.stringify({ type: "response_item", timestamp: at(1), payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
  const said = ["# AGENTS.md instructions for /x", "<environment_context>", "[bb message from thread:thr_1]", "привет"].map(user);
  expect(parseLines([...said, line], "codex", SID, {}).hours[0]).toMatchObject({ tokens: 100, read: 80, written: 20, messages: 1 });
});
