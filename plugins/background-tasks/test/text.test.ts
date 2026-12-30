import { describe, expect, it } from "vitest";
import { stepsOf, readPrompt, summarizeInput } from "../transcript";
import { stringsFor } from "../strings";
import { appendOutput, cleanTerminalText, formatBytes, formatDuration, formatElapsed, MAX_OUTPUT_CHARS, mergeSteps, mergeTexts, withoutTrailer } from "../text";

describe("terminal text", () => {
  it("drops colour codes, OSC titles and other escapes", () => {
    expect(cleanTerminalText("\u001b[31mred\u001b[0m \u001b]0;title\u0007ok\u001b[2K")).toBe("red ok");
  });

  it("keeps the last drawing of a line redrawn with carriage returns", () => {
    expect(cleanTerminalText("progress 10%\rprogress 50%\rprogress 100%\ndone\r\n")).toBe("progress 100%\ndone\n");
    expect(cleanTerminalText("50%\r")).toBe("50%");
  });

  it("stays quick on long runs of line breaks", () => {
    const started = performance.now();
    expect(cleanTerminalText("\r".repeat(MAX_OUTPUT_CHARS))).toBe("");
    const breaks = "\n".repeat(200_000) + "x";
    expect(withoutTrailer(breaks)).toBe(breaks);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("never lets an unterminated string control hide the lines after it", () => {
    expect(cleanTerminalText("a\u001b]0;title\nnext line\n")).toBe("a\nnext line\n");
  });

  it("drops control characters but keeps tabs", () => {
    expect(cleanTerminalText("a\u0007b\tc\u0000")).toBe("ab\tc");
  });

  it("keeps a bounded buffer and marks what it dropped", () => {
    const big = "line\n".repeat(MAX_OUTPUT_CHARS / 4);
    const buffer = appendOutput({ text: "", trimmed: false, revision: 0 }, big, true, false);
    expect(buffer.text.length).toBeLessThanOrEqual(MAX_OUTPUT_CHARS);
    expect(buffer.text.startsWith("line\n")).toBe(true);
    expect(buffer.trimmed).toBe(true);
    expect(appendOutput({ text: "a", trimmed: false, revision: 1 }, "b", false, true)).toEqual({ text: "ab", trimmed: true, revision: 2 });
    expect(appendOutput({ text: "a", trimmed: true, revision: 2 }, "new", true, false)).toEqual({ text: "new", trimmed: false, revision: 3 });
  });

  it("drops the partial first line of a read that skipped ahead, and counts changes that keep the length", () => {
    expect(appendOutput({ text: "", trimmed: false, revision: 0 }, "31mred\nwhole\n", true, true).text).toBe("whole\n");
    const full = { text: "x".repeat(MAX_OUTPUT_CHARS), trimmed: true, revision: 5 };
    const next = appendOutput(full, "y".repeat(10), false, false);
    expect(next.text.length).toBe(full.text.length);
    expect(next.revision).toBe(6);
    expect(appendOutput(next, "", false, false)).toBe(next);
  });
});

describe("agent transcript", () => {
  const assistant = (content: unknown[]) => JSON.stringify({ type: "assistant", message: { role: "assistant", content } });
  const user = (content: unknown) => JSON.stringify({ type: "user", parentUuid: null, message: { role: "user", content } });

  it("turns texts, tool calls and their outcomes into steps", () => {
    expect(
      stepsOf(
        assistant([
          { type: "thinking", thinking: "" },
          { type: "text", text: " Looking at the diff. " },
          { type: "tool_use", id: "tu1", name: "Bash", input: { command: "git diff\n--stat", description: "Show the diff" } },
        ]),
      ),
    ).toEqual([
      { kind: "text", text: "Looking at the diff." },
      { kind: "tool", id: "tu1", tool: "Bash", text: "Show the diff" },
    ]);
    expect(stepsOf(user([{ type: "tool_result", tool_use_id: "tu1", is_error: true, content: "boom" }]))).toEqual([
      { kind: "result", id: "tu1", error: true },
    ]);
  });

  it("shows the handback as the report", () => {
    expect(stepsOf(assistant([{ type: "tool_use", id: "h", name: "SubagentHandback", input: { message: "All good." } }]))).toEqual([
      { kind: "report", text: "All good." },
    ]);
  });

  it("skips meta lines, bookkeeping records and broken lines", () => {
    expect(stepsOf(JSON.stringify({ type: "api-request-shape", shape: {} }))).toEqual([]);
    expect(stepsOf(JSON.stringify({ type: "user", isMeta: true, message: { content: [{ type: "tool_result", tool_use_id: "x" }] } }))).toEqual([]);
    expect(stepsOf('{"type":"assistant",')).toEqual([]);
  });

  it("reads the prompt but not an injected reminder", () => {
    expect(readPrompt(user("Review the ADR."))).toBe("Review the ADR.");
    expect(readPrompt(user("<system-reminder>x</system-reminder>"))).toBeNull();
    expect(readPrompt(user([{ type: "text", text: "Part one" }, { type: "image" }]))).toBe("Part one");
  });

  it("summarizes a tool input by its most telling field", () => {
    expect(summarizeInput({ file_path: "/a/b.ts", limit: 3 })).toBe("/a/b.ts");
    expect(summarizeInput({ pattern: "x".repeat(400) }).length).toBe(240);
    expect(summarizeInput(null)).toBe("");
  });

  it("merges an outcome into its call and keeps the newest steps", () => {
    let merged = mergeSteps([], [{ kind: "tool", id: "a", tool: "Read", text: "f" }, { kind: "text", text: "hi" }], 0);
    merged = mergeSteps(merged.steps, [{ kind: "result", id: "a", error: false }, { kind: "result", id: "unknown", error: true }], merged.nextKey);
    expect(merged.steps).toEqual([
      { key: 0, kind: "tool", id: "a", tool: "Read", text: "f", status: "ok" },
      { key: 1, kind: "text", text: "hi" },
    ]);
    const many = mergeSteps([], Array.from({ length: 900 }, (_, index) => ({ kind: "text" as const, text: String(index) })), 0);
    expect(many.steps).toHaveLength(800);
    expect(many.steps[0]).toMatchObject({ text: "100" });
  });
});

const en = stringsFor("en");
const ru = stringsFor("ru");

describe("time", () => {
  it("formats elapsed and finished durations", () => {
    expect(formatElapsed(42_400, en)).toBe("42s");
    expect(formatElapsed(3 * 60_000 + 5_000, en)).toBe("3m");
    expect(formatElapsed(65 * 60_000, en)).toBe("1h 5m");
    expect(formatElapsed(120 * 60_000, en)).toBe("2h");
    expect(formatElapsed(-5, en)).toBe("0s");
    expect(formatDuration(389_990, en)).toBe("6m 30s");
    expect(formatDuration(120_000, en)).toBe("2m");
  });

  it("follows the language", () => {
    expect([42_400, 65 * 60_000, 120 * 60_000].map((ms) => formatElapsed(ms, ru))).toEqual(["42 с", "1 ч 5 мин", "2 ч"]);
    expect([389_990, 120_000].map((ms) => formatDuration(ms, ru))).toEqual(["6 мин 30 с", "2 мин"]);
  });
});

describe("a command's files", () => {
  it("does not count the line Claude Code adds as the command's output", () => {
    expect(withoutTrailer("done\n\n[exited with code 0]\n")).toBe("done");
    expect(withoutTrailer("\n[killed]\n")).toBe("");
    expect(withoutTrailer("[exited with code 0]\nmore\n")).toBe("[exited with code 0]\nmore\n");
  });

  it("grows a log by its new part and swaps a source whole", () => {
    const chunk = (text: string, cursor: number, reset: boolean) => ({ mode: "tail" as const, file: 0, chunk: { found: true, text, cursor, reset, skippedBytes: 0 } });
    let texts = mergeTexts(new Map(), [chunk("a\n", 2, true), { mode: "whole", file: 1, version: "1", text: "old", truncated: false }]);
    texts = mergeTexts(texts, [chunk("b\n", 4, false), { mode: "whole", file: 1, version: "2", text: "new", truncated: false }]);
    expect(texts.get(0)).toMatchObject({ cursor: 4, buffer: { text: "a\nb\n" } });
    expect(texts.get(1)).toMatchObject({ version: "2", text: "new" });
    expect(mergeTexts(texts, [])).toBe(texts);
  });

  it("writes sizes, numbers and plurals the way of each language", () => {
    expect([955, 1946, 12_582_912].map((bytes) => formatBytes(bytes, en))).toEqual(["955 B", "1.9 KB", "12 MB"]);
    expect([955, 1946, 12_582_912].map((bytes) => formatBytes(bytes, ru))).toEqual(["955 Б", "1,9 КБ", "12 МБ"]);
    expect([1, 2, 1200].map(en.lines)).toEqual(["1 line", "2 lines", "1,200 lines"]);
    expect([1, 3, 5, 11, 21].map(ru.lines)).toEqual(["1 строка", "3 строки", "5 строк", "11 строк", "21 строка"]);
    expect(en.usage(1234, 1, "6m")).toBe("1,234 tokens · 1 tool call · 6m");
    expect(ru.usage(12345, 1, "6 мин")).toBe("Токенов: 12\u00a0345 · инструментов: 1 · 6 мин");
  });
});
