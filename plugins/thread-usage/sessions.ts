import type { Call } from "./schema";

function integer(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
function name(value: unknown) {
  return typeof value === "string" && /^[\w./:+@-]{1,120}$/.test(value) ? value : "";
}
function object(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

// Only timestamps, model/tool names and counters leave the machine.
// Streaming blocks for the same Claude request share the same usage.
export async function parseSession(
  lines: AsyncIterable<string> | Iterable<string>,
  provider: "codex" | "claude-code",
  id: string,
  since: number,
) {
  const calls = new Map<string, Call>();
  const legacy: Call[] = [];
  let cursor = 0,
    model = "",
    previousTotal = 0,
    partial = false;
  const actions = new Set<string>();
  for await (const line of lines) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try {
      row = object(JSON.parse(line));
    } catch {
      partial = true;
      continue;
    }
    const at = Date.parse(String(row.timestamp));
    if (!Number.isFinite(at) || at < since) continue;

    if (provider === "claude-code") {
      if (row.sessionId !== id) continue;
      if (row.type === "user") {
        cursor = at;
        continue;
      }
      if (row.type !== "assistant") continue;
      const msg = object(row.message);
      const key = name(row.requestId) || name(msg.id);
      if (!key || msg.model === "<synthetic>") continue;
      const u = object(msg.usage);
      const read = integer(u.cache_read_input_tokens),
        write = integer(u.cache_creation_input_tokens);
      const input = integer(u.input_tokens) + read + write,
        output = integer(u.output_tokens);
      const prev = calls.get(key);
      if (!input && !output && !prev) continue;
      const tools = Array.isArray(msg.content)
        ? msg.content
            .map(object)
            .filter((x) => x.type === "tool_use")
            .map((x) => name(x.name))
            .filter(Boolean)
        : [];
      const names = prev && prev.action !== "Response" ? [prev.action, ...tools] : tools;
      calls.set(key, {
        start: prev?.start ?? Math.min(cursor || at, at),
        end: at,
        model: name(msg.model) || "Claude",
        action: names.join(", ").slice(0, 100) || "Response",
        source: provider,
        tokens:
          prev && !input && !output
            ? prev.tokens
            : { input, output, read, write, reasoning: 0, total: input + output },
      });
      cursor = at;
      continue;
    }

    const p = object(row.payload);
    if (row.type === "turn_context") model = name(p.model);
    if (row.type === "event_msg" && p.type === "task_started") {
      cursor = at;
      actions.clear();
    }
    if (row.type === "response_item") {
      if (typeof p.type === "string" && p.type.endsWith("_output")) cursor = at;
      if (p.type === "function_call" || p.type === "custom_tool_call") {
        const tool = name(p.name);
        if (tool) actions.add(tool);
      }
    }
    const record = row.type === "token_usage_record";
    if (!record && !(row.type === "event_msg" && p.type === "token_count" && !calls.size)) continue;
    if (record && p.thread_id && p.thread_id !== id) continue;
    const info = object(p.info);
    const u = object(record ? p.usage : info.last_token_usage);
    const total = integer(u.total_tokens);
    if (!total) continue;
    const cumulative = integer(object(record ? p.thread_token_usage : info.total_token_usage).total_tokens);
    if (!record && cumulative && cumulative === previousTotal) continue;
    previousTotal = cumulative;
    const entry: Call = {
      start: Math.min(cursor || at, at),
      end: at,
      model: name(p.model) || model || "Codex",
      source: provider,
      action: [...actions].join(", ").slice(0, 100) || "Response",
      tokens: {
        input: integer(u.input_tokens),
        output: integer(u.output_tokens),
        read: integer(u.cached_input_tokens),
        write: integer(u.cache_write_input_tokens),
        reasoning: integer(u.reasoning_output_tokens),
        total,
      },
    };
    if (record) {
      const key = name(p.response_id) || String(cumulative || at);
      if (!calls.has(key)) calls.set(key, entry);
    } else legacy.push(entry);
    cursor = at;
    actions.clear();
  }
  return { calls: calls.size ? Array.from(calls.values()) : legacy, partial };
}
