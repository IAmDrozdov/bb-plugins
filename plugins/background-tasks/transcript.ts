// Turns lines of a Claude Code subagent transcript (JSONL) into readable steps.
import type { Step } from "./shared";

const MAX_TEXT = 20_000;
const MAX_SUMMARY = 240;

const clip = (text: string, max: number) => (text.length > max ? text.slice(0, max - 1) + "…" : text);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SUMMARY_KEYS = ["description", "command", "file_path", "path", "pattern", "url", "query", "prompt", "skill", "subject"];

/** One line about what a tool call does, taken from its input. */
export function summarizeInput(input: unknown): string {
  if (!isRecord(input)) return "";
  for (const key of SUMMARY_KEYS) {
    const value = input[key];
    if (typeof value === "string" && value.trim() !== "") {
      const line = value.trim().split("\n", 1)[0] ?? "";
      return clip(line, MAX_SUMMARY);
    }
  }
  return "";
}

/** A user-turn string the harness injected, not words of the caller. */
const isInjected = (text: string) => /^\s*<(system-reminder|local-command|command-name|task-notification)/.test(text);

/** The prompt the agent was started with: the transcript's first user message. */
export function readPrompt(line: string): string | null {
  const record = parse(line);
  if (record === null || record.type !== "user" || record.isMeta === true || !isRecord(record.message)) return null;
  const content = record.message.content;
  if (typeof content === "string") return isInjected(content) ? null : clip(content, MAX_TEXT);
  if (!Array.isArray(content)) return null;
  const text = content.filter(isRecord).filter((block) => block.type === "text" && typeof block.text === "string").map((block) => block.text as string).join("\n");
  return text === "" || isInjected(text) ? null : clip(text, MAX_TEXT);
}

function parse(line: string): Record<string, unknown> | null {
  if (!line.startsWith("{")) return null;
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** The readable steps in one transcript line: texts, tool calls, tool outcomes and the final report. */
export function stepsOf(line: string): Step[] {
  const record = parse(line);
  if (record === null || record.isMeta === true || !isRecord(record.message)) return [];
  const content = record.message.content;
  if (!Array.isArray(content)) return [];
  const steps: Step[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (record.type === "assistant") {
      if (block.type === "text" && typeof block.text === "string" && block.text.trim() !== "") {
        steps.push({ kind: "text", text: clip(block.text.trim(), MAX_TEXT) });
      } else if (block.type === "tool_use" && typeof block.name === "string" && typeof block.id === "string") {
        const input = block.input;
        if (block.name === "SubagentHandback" && isRecord(input) && typeof input.message === "string") {
          steps.push({ kind: "report", text: clip(input.message, MAX_TEXT) });
        } else {
          steps.push({ kind: "tool", id: block.id, tool: clip(block.name, 80), text: summarizeInput(input) });
        }
      }
    } else if (record.type === "user" && block.type === "tool_result" && typeof block.tool_use_id === "string") {
      steps.push({ kind: "result", id: block.tool_use_id, error: block.is_error === true });
    }
  }
  return steps;
}
