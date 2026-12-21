// Token counters from Claude Code and Codex session logs, read incrementally and bucketed by hour.
import { z } from "zod";

/** `claude-second`: a second Claude Code account, with its own config folder, logs and weekly limit. */
export const providerSchema = z.enum(["claude-code", "codex", "claude-second"]);
export type Provider = z.infer<typeof providerSchema>;
export const SECOND = "claude-second" satisfies Provider;
export const isClaude = (provider: Provider) => provider !== "codex";

export const hourSchema = z.object({
  /** Epoch hour: Math.floor(ms / 3_600_000). */
  hour: z.number().int(),
  /** Input, cache reads, cache writes and output, as the provider reports them. */
  tokens: z.number(),
  /** Tokens weighted by their price, for the limit estimate. */
  weighted: z.number(),
  /** Tokens read from the prompt cache. */
  read: z.number(),
  /** The rest: fresh input, cache writes and output. */
  written: z.number(),
  /** Times the user acted: messages sent and forms of questions answered. */
  messages: z.number(),
});
export type HourUsage = z.infer<typeof hourSchema>;

/** Parser state carried from one read of a file to the next. */
export interface Carry {
  /** Claude: the request counted last; its later content blocks repeat its usage. */
  key?: string;
  tokens?: number;
  weighted?: number;
  read?: number;
  hour?: number;
  /** Claude: when the user last acted; a log can repeat its history, with the old times. */
  acted?: number;
  /** Codex: the file has per-response records, so the legacy token_count events are duplicates. */
  records?: boolean;
  /** Codex: the cumulative total of the last legacy event counted. */
  total?: number;
}

export const limitReadingSchema = z.object({ at: z.number(), usedPercent: z.number(), resetsAt: z.number() });
/** A weekly limit reading Codex logs beside its token counts. */
export type LimitReading = z.infer<typeof limitReadingSchema>;

export interface Chunk {
  hours: HourUsage[];
  carry: Carry;
  /** The latest weekly limit reading in the chunk; Codex only. */
  limit: LimitReading | null;
  /** The last titles seen in this chunk; a custom title is one the user set. */
  aiTitle: string | null;
  customTitle: string | null;
}

const HOUR_MS = 3_600_000;
const int = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
const obj = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};

/** Relative price of a Claude model; the limit estimate only needs the ratios. */
export function modelWeight(model: string): number {
  if (/haiku/i.test(model)) return 0.2;
  if (/sonnet/i.test(model)) return 0.6;
  return 1;
}

/** Price-weighted tokens of one Claude response: cache reads are cheap, output is dear. */
export function claudeWeighted(model: string, usage: Record<string, unknown>): number {
  const creation = obj(usage.cache_creation);
  const hourWrites = int(creation.ephemeral_1h_input_tokens);
  const writes = int(usage.cache_creation_input_tokens);
  const shortWrites = Math.max(0, writes - hourWrites);
  return (
    modelWeight(model) *
    (int(usage.input_tokens) +
      1.25 * shortWrites +
      2 * hourWrites +
      0.1 * int(usage.cache_read_input_tokens) +
      5 * int(usage.output_tokens))
  );
}

/** Price-weighted tokens of one Codex response; input_tokens includes the cached part. */
export function codexWeighted(usage: Record<string, unknown>): number {
  const cached = int(usage.cached_input_tokens);
  const fresh = Math.max(0, int(usage.input_tokens) - cached);
  return fresh + 0.1 * cached + 1.25 * int(usage.cache_write_input_tokens) + 4 * int(usage.output_tokens);
}

/** Text that stands in a user's place but nobody typed: notices of bb and the CLI, messages of other agents, context. */
const NOT_TYPED = /^\s*(?:\[bb (?:system|message|automation)|\[Request interrupted|# AGENTS\.md instructions|The following is the Codex agent history|<(?!pasted_content))/;

/** The text of a message's content, or null when it has none. */
function textOf(content: unknown): string | null {
  if (typeof content === "string") return content;
  const texts = Array.isArray(content) ? content.map((block) => obj(block).text).filter((text) => typeof text === "string") : [];
  return texts.length > 0 ? texts.join("\n") : null;
}

/**
 * Whether a person wrote it. Claude names the origin; a bb thread's log has none and runs as `sdk-cli`,
 * and without an origin elsewhere it is a script.
 */
function isTyped(row: Record<string, unknown>, origin: unknown, content: unknown): boolean {
  const kind = obj(origin).kind;
  if (kind !== undefined) return kind === "human";
  if (row.entrypoint !== "sdk-cli") return false;
  const text = textOf(content);
  return text === null ? Array.isArray(content) && content.length > 0 : !NOT_TYPED.test(text);
}

/** Whether a Claude line is the user acting: a message, one sent while the agent worked, or a form of questions answered. */
function isUserAction(row: Record<string, unknown>): boolean {
  if (row.isSidechain === true) return false;
  if (row.type === "attachment") {
    const queued = obj(row.attachment);
    return queued.type === "queued_command" && queued.commandMode === "prompt" && isTyped(row, queued.origin, queued.prompt);
  }
  if (row.type !== "user" || row.isMeta === true || row.isCompactSummary === true) return false;
  const content = obj(row.message).content;
  if (Array.isArray(content) && content.some((block) => obj(block).type === "tool_result"))
    return Object.keys(obj(obj(row.toolUseResult).answers)).length > 0;
  return isTyped(row, row.origin, content);
}

/** A bucket with nothing counted yet. */
export const emptyHour = (hour: number): HourUsage => ({ hour, tokens: 0, weighted: 0, read: 0, written: 0, messages: 0 });
/** Adds one bucket's counts to another. */
export function addUsage(sum: HourUsage, more: Omit<HourUsage, "hour">): void {
  sum.tokens += more.tokens;
  sum.weighted += more.weighted;
  sum.read += more.read;
  sum.written += more.written;
  sum.messages += more.messages;
}

/** Folds the complete lines of one chunk into hour buckets. `sessionId` filters lines copied from another session. */
export function parseLines(lines: Iterable<string>, provider: Provider, sessionId: string, carry: Carry): Chunk {
  const buckets = new Map<number, HourUsage>();
  const next: Carry = { ...carry };
  let aiTitle: string | null = null;
  let customTitle: string | null = null;
  let limit: LimitReading | null = null;
  const add = (hour: number, tokens: number, weighted: number, read: number, messages = 0) => {
    const bucket = buckets.get(hour) ?? emptyHour(hour);
    addUsage(bucket, { tokens, weighted, read, written: Math.max(0, tokens - read), messages });
    buckets.set(hour, bucket);
  };

  for (const line of lines) {
    let row: Record<string, unknown>;
    try {
      row = obj(JSON.parse(line));
    } catch {
      continue;
    }
    if (isClaude(provider)) {
      if (row.type === "ai-title" && typeof row.aiTitle === "string") aiTitle = row.aiTitle;
      if (row.type === "custom-title" && typeof row.customTitle === "string") customTitle = row.customTitle;
      if (row.type !== "assistant" && row.type !== "user" && row.type !== "attachment") continue;
      if (typeof row.sessionId === "string" && row.sessionId !== sessionId) continue;
      if (row.type !== "assistant") {
        const sent = Date.parse(String(row.timestamp));
        if (Number.isFinite(sent) && sent > (next.acted ?? 0) && isUserAction(row)) {
          next.acted = sent;
          add(Math.floor(sent / HOUR_MS), 0, 0, 0, 1);
        }
        continue;
      }
      const message = obj(row.message);
      const model = typeof message.model === "string" ? message.model : "";
      if (model === "<synthetic>") continue;
      const usage = obj(message.usage);
      const key = typeof row.requestId === "string" ? row.requestId : typeof message.id === "string" ? message.id : "";
      const at = Date.parse(String(row.timestamp));
      if (!key || !Number.isFinite(at)) continue;
      const tokens =
        int(usage.input_tokens) +
        int(usage.output_tokens) +
        int(usage.cache_read_input_tokens) +
        int(usage.cache_creation_input_tokens);
      const weighted = claudeWeighted(model, usage);
      const read = int(usage.cache_read_input_tokens);
      if (key === next.key) {
        // A later block of the same response: count only what grew.
        const hour = next.hour ?? Math.floor(at / HOUR_MS);
        const dt = Math.max(0, tokens - (next.tokens ?? 0));
        const dw = Math.max(0, weighted - (next.weighted ?? 0));
        if (dt || dw) add(hour, dt, dw, Math.min(dt, Math.max(0, read - (next.read ?? 0))));
        next.read = Math.max(read, next.read ?? 0);
        next.tokens = Math.max(tokens, next.tokens ?? 0);
        next.weighted = Math.max(weighted, next.weighted ?? 0);
        continue;
      }
      if (!tokens) continue;
      const hour = Math.floor(at / HOUR_MS);
      add(hour, tokens, weighted, read);
      Object.assign(next, { key, tokens, weighted, read, hour });
      continue;
    }

    const payload = obj(row.payload);
    const at = Date.parse(String(row.timestamp));
    if (!Number.isFinite(at)) continue;
    if (row.type === "token_usage_record") {
      if (typeof payload.thread_id === "string" && payload.thread_id !== sessionId) continue;
      next.records = true;
      const usage = obj(payload.usage);
      const tokens = int(usage.total_tokens);
      if (tokens) add(Math.floor(at / HOUR_MS), tokens, codexWeighted(usage), Math.min(tokens, int(usage.cached_input_tokens)));
      continue;
    }
    if (row.type === "response_item" && payload.type === "message" && payload.role === "user" && !NOT_TYPED.test(textOf(payload.content) ?? "<"))
      add(Math.floor(at / HOUR_MS), 0, 0, 0, 1);
    if (row.type !== "event_msg" || payload.type !== "token_count") continue;
    const weekly = obj(obj(payload.rate_limits).secondary);
    if (weekly.window_minutes === 10080 && typeof weekly.used_percent === "number" && typeof weekly.resets_at === "number")
      limit = { at, usedPercent: weekly.used_percent, resetsAt: weekly.resets_at * 1000 };
    if (next.records) continue;
    const info = obj(payload.info);
    const total = int(obj(info.total_token_usage).total_tokens);
    if (total && total === next.total) continue;
    next.total = total;
    const usage = obj(info.last_token_usage);
    const tokens = int(usage.total_tokens);
    if (tokens) add(Math.floor(at / HOUR_MS), tokens, codexWeighted(usage), Math.min(tokens, int(usage.cached_input_tokens)));
  }
  return { hours: [...buckets.values()], carry: next, limit, aiTitle, customTitle };
}

// Cheap byte checks before JSON.parse: most log lines carry no counters.
const MARKERS = ['"usage"', '"token_count"', '"role":"user","content":[{"type":"input_text"', '"queued_command"', '"answers":{', '"ai-title"', '"custom-title"'].map((m) => Buffer.from(m));

// Claude's user lines are mostly tool results, long and of no use here.
const USER = Buffer.from('"type":"user"');
const TOOL_RESULT = Buffer.from('"tool_result"');
const matters = (line: Buffer) =>
  MARKERS.some((marker) => line.indexOf(marker) !== -1) || (line.indexOf(USER) !== -1 && line.indexOf(TOOL_RESULT) === -1);

/** Splits a buffer into its complete lines that may matter; `consumed` is the byte length up to the last newline. */
export function relevantLines(buffer: Buffer): { lines: string[]; consumed: number } {
  const lines: string[] = [];
  let start = 0;
  for (;;) {
    const end = buffer.indexOf(10, start);
    if (end === -1) break;
    const line = buffer.subarray(start, end);
    if (matters(line)) lines.push(line.toString("utf8"));
    start = end + 1;
  }
  return { lines, consumed: start };
}
