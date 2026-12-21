import type { Call, Span, Thread, Tokens, Workflow } from "./schema";

export function sumTokens(items: Tokens[]): Tokens {
  const sums = { input: 0, read: 0, write: 0, output: 0, reasoning: 0, total: 0 };
  for (const t of items) {
    for (const k of Object.keys(sums) as (keyof Tokens)[]) sums[k] += t[k];
  }
  return sums;
}

export function union(spans: Span[]): Span[] {
  const merged: Span[] = [];
  for (const { start, end } of spans.slice().sort((a, b) => a.start - b.start)) {
    const prev = merged.at(-1);
    if (!prev || start > prev.end) merged.push({ start, end });
    else prev.end = Math.max(prev.end, end);
  }
  return merged;
}
export function duration(spans: Span[]) {
  return union(spans).reduce((n, s) => n + s.end - s.start, 0);
}

export function summarize(threads: Thread[], runs: Workflow[]) {
  const calls = threads.flatMap((t) => t.calls);
  const responses = calls.filter((c) => c.source !== "aggregate");
  const tools = threads.flatMap((t) => t.tools);
  const turns = threads.flatMap((t) => t.turns);
  const work = union([...turns, ...responses, ...tools, ...runs]);
  const start = work[0]?.start ?? 0;
  const end = work.at(-1)?.end ?? start;
  const active = duration(work);
  return {
    calls,
    responses,
    tools,
    turns,
    start,
    end,
    active,
    idle: end - start - active,
    llm: duration(responses),
    toolTime: duration(tools),
    workflowTime: duration(runs),
    tokens: sumTokens(calls.map((c) => c.tokens)),
    partial: responses.length < calls.length,
  };
}

export function byModel(calls: Call[]) {
  const groups = new Map<string, Call[]>();
  for (const c of calls) {
    const group = groups.get(c.model) ?? [];
    group.push(c);
    groups.set(c.model, group);
  }
  return Array.from(groups, ([model, rows]) => ({
    model,
    calls: rows.filter((c) => c.source !== "aggregate").length,
    tokens: sumTokens(rows.map((c) => c.tokens)),
  })).sort((a, b) => b.tokens.total - a.tokens.total);
}

export function byTool(threads: Thread[]) {
  const grouped = new Map<string, Thread["tools"]>();
  for (const t of threads) {
    for (const tool of t.tools) {
      const entries = grouped.get(tool.name) ?? [];
      entries.push(tool);
      grouped.set(tool.name, entries);
    }
  }
  return Array.from(grouped, ([name, tools]) => ({
    name,
    count: tools.length,
    elapsed: duration(tools),
    failures: tools.filter((t) => t.state === "failed").length,
  })).sort((a, b) => b.elapsed - a.elapsed);
}

export function share(part: number, total: number) {
  return (total ? Math.min(100, Math.max(0, (100 * part) / total)) : 0) + "%";
}

export function percent(part: number, total: number) {
  if (!total) return "—";
  const ratio = (100 * part) / total;
  if (ratio > 0 && ratio < 0.1) return "<0.1%";
  if (ratio > 99.9 && ratio < 100) return ">99.9%";
  return Math.round(ratio * 10) / 10 + "%";
}

export function byAgent(calls: Call[]) {
  const groups = new Map<string, Call[]>();
  for (const c of calls) {
    if (!c.agent || c.source === "aggregate") continue;
    const entries = groups.get(c.agent) ?? [];
    entries.push(c);
    groups.set(c.agent, entries);
  }
  return Array.from(groups, ([agent, rows]) => ({
    agent,
    model: rows[0].model,
    calls: rows.length,
    tokens: sumTokens(rows.map((row) => row.tokens)),
  }));
}
