// Pure helpers for what the app shows: terminal text, agent steps, elapsed time.
import type { FileText, Step } from "./shared";

// CSI and OSC sequences, string controls (DCS, SOS, PM, APC), charset picks and two-byte escapes.
// A string control never runs past its line, so an unterminated one cannot hide the output after it.
const ANSI =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u009b[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b\n]*(?:\u0007|\u001b\\)?|\u001b[PX^_][^\u001b\n]*(?:\u001b\\)?|\u001b[()*+][0-9A-Za-z]|\u001b[@-Z\\-_]/g;
// Every C0 control but tab and newline, DEL, and a lone ESC left from a sequence cut in half.
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** Command output as plain text: escape codes dropped, and a line redrawn with `\r` shows its last drawing. */
export function cleanTerminalText(text: string): string {
  let out = text.replace(ANSI, "").replace(/(?<!\r)\r+\n/g, "\n");
  if (out.includes("\r")) {
    out = out
      .split("\n")
      .map((line) => {
        const parts = line.split("\r");
        for (let index = parts.length - 1; index >= 0; index--) if (parts[index] !== "") return parts[index];
        return "";
      })
      .join("\n");
  }
  return out.replace(CONTROLS, "");
}

const TRAILER = /(?<!\n)\n*\[(?:exited with code -?\d+|killed)\]\n*$/;
/** A command's output without the line Claude Code adds at its end; the status line already says it. */
export const withoutTrailer = (text: string) => text.replace(TRAILER, "");

export const MAX_OUTPUT_CHARS = 400_000;

export interface OutputBuffer {
  text: string;
  /** Older output was dropped to keep the buffer bounded. */
  trimmed: boolean;
  /** Grows with every change, even one that leaves the length as it was. */
  revision: number;
}

export const EMPTY_OUTPUT: OutputBuffer = { text: "", trimmed: false, revision: 0 };

/** Appends to (or replaces) the buffered output, dropping the oldest whole lines past the limit. */
export function appendOutput(buffer: OutputBuffer, text: string, reset: boolean, skipped: boolean): OutputBuffer {
  if (text === "" && !reset && !skipped) return buffer;
  // A read that skipped bytes starts mid-line, perhaps inside an escape code: that partial line is dropped.
  const body = skipped ? text.slice(text.indexOf("\n") + 1) : text;
  let next = reset ? body : buffer.text + body;
  let trimmed = (reset ? false : buffer.trimmed) || skipped;
  if (next.length > MAX_OUTPUT_CHARS) {
    const cut = next.indexOf("\n", next.length - MAX_OUTPUT_CHARS);
    next = next.slice(cut === -1 ? next.length - MAX_OUTPUT_CHARS : cut + 1);
    trimmed = true;
  }
  return { text: next, trimmed, revision: buffer.revision + 1 };
}

/** A file's text as the client holds it: an output's growing end, or a source from its start. */
export type ShownText = { mode: "tail"; cursor: number; buffer: OutputBuffer } | { mode: "whole"; version: string; text: string; truncated: boolean };

export function mergeTexts(previous: ReadonlyMap<number, ShownText>, incoming: readonly FileText[]): ReadonlyMap<number, ShownText> {
  if (incoming.length === 0) return previous;
  const next = new Map(previous);
  for (const text of incoming) {
    if (text.mode === "whole") {
      next.set(text.file, { mode: "whole", version: text.version, text: text.text, truncated: text.truncated });
      continue;
    }
    const held = previous.get(text.file);
    const buffer = held?.mode === "tail" ? held.buffer : EMPTY_OUTPUT;
    next.set(text.file, { mode: "tail", cursor: text.chunk.cursor, buffer: appendOutput(buffer, text.chunk.text, text.chunk.reset, text.chunk.skippedBytes > 0) });
  }
  return next;
}

export type ToolStatus = "running" | "ok" | "error";
export type ShownStep =
  | { key: number; kind: "text" | "report"; text: string }
  | { key: number; kind: "tool"; id: string; tool: string; text: string; status: ToolStatus };

export const MAX_STEPS = 800;

/** Adds new transcript steps; a tool's outcome updates its call instead of adding a row. */
export function mergeSteps(previous: readonly ShownStep[], incoming: readonly Step[], firstKey: number): { steps: ShownStep[]; nextKey: number } {
  const steps = [...previous];
  let key = firstKey;
  for (const step of incoming) {
    if (step.kind === "result") {
      for (let index = steps.length - 1; index >= 0; index--) {
        const shown = steps[index]!;
        if (shown.kind === "tool" && shown.id === step.id) {
          steps[index] = { ...shown, status: step.error ? "error" : "ok" };
          break;
        }
      }
    } else if (step.kind === "tool") {
      steps.push({ key: key++, kind: "tool", id: step.id, tool: step.tool, text: step.text, status: "running" });
    } else {
      steps.push({ key: key++, kind: step.kind, text: step.text });
    }
  }
  return { steps: steps.length > MAX_STEPS ? steps.slice(-MAX_STEPS) : steps, nextKey: key };
}

/** "42 с", "3 мин", "1 ч 5 мин". */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} с`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `${hours} ч` : `${hours} ч ${minutes % 60} мин`;
}

/** "6 мин 30 с" for a finished run: seconds stay up to an hour. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60 || seconds >= 3600) return formatElapsed(seconds * 1000);
  const rest = seconds % 60;
  return rest === 0 ? `${Math.floor(seconds / 60)} мин` : `${Math.floor(seconds / 60)} мин ${rest} с`;
}

const COUNT = new Intl.NumberFormat("ru-RU");
export const formatCount = (value: number) => COUNT.format(value);

/** The first line of a description: commands without one carry the whole script. */
export function firstLine(text: string, max = 160): string {
  const line = text.split("\n", 1)[0]?.trim() ?? "";
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
}

const SIZE = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
/** "955 Б", "1,9 КБ", "12 МБ". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  const kilo = bytes / 1024;
  if (kilo < 1024) return `${SIZE.format(kilo >= 100 ? Math.round(kilo) : kilo)} КБ`;
  return `${SIZE.format(kilo / 1024)} МБ`;
}
