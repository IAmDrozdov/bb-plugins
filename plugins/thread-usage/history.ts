import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Call, Tokens, Tool, Turn, Workflow } from "./schema";
import { sumTokens } from "./metrics";

export type Sdk = BbPluginApi["sdk"];
export type Row = Awaited<ReturnType<Sdk["threads"]["events"]["list"]>>[number];
type Usage = Extract<Row, { type: "thread/tokenUsage/updated" }>["data"]["tokenUsage"]["total"];
export const eventTypes = [
  "client/turn/requested",
  "turn/started",
  "turn/completed",
  "provider/modelFallback",
  "thread/identity",
  "thread/tokenUsage/updated",
  "item/started",
  "item/completed",
  "item/backgroundTask/completed",
  "item/backgroundTask/progress",
  "item/delegation/completed",
] as const;

export function normalize(u: Usage): Tokens {
  const write = u.cacheWriteInputTokens ?? 0;
  const read = u.cacheReadInputTokens ?? Math.max(0, u.cachedInputTokens - write);
  // Codex input already includes cache. Claude reports fresh input separately.
  return {
    input: u.totalTokens - u.outputTokens,
    read,
    write,
    output: u.outputTokens,
    reasoning: u.reasoningOutputTokens,
    total: u.totalTokens,
  };
}

function remainder(total: Tokens, counted: Tokens) {
  const diff = { ...total };
  for (const key of Object.keys(diff) as (keyof Tokens)[])
    diff[key] = Math.max(0, total[key] - counted[key]);
  return diff;
}

const toolNames: Record<string, string> = {
  commandExecution: "Shell",
  fileChange: "File change",
  fileRead: "File read",
  imageView: "Image view",
  imageGeneration: "Image generation",
  webSearch: "Web search",
  webFetch: "Web fetch",
  search: "Search",
  backgroundTask: "Background task",
  delegation: "Delegation",
  contextCompaction: "Compaction",
};

interface Session {
  snapshots: { total: Tokens; last: Tokens; at: number; model: string; start: number }[];
  since: number;
}

export class History {
  turns: Turn[] = [];
  tools: Tool[] = [];
  sessions = new Map<string, Session>();
  runIds = new Set<string>();
  nativeRuns = new Map<string, Workflow>();
  private running = new Map<string, Turn>();
  private opened = new Map<string, Tool>();
  private model = "";
  private lastAt = 0;

  ingest(e: Row) {
    const at = e.createdAt;
    this.lastAt = at;
    const turnId = e.scope.kind === "turn" ? e.scope.turnId : "";
    const turn = this.running.get(turnId);
    if (
      "providerThreadId" in e.data &&
      e.data.providerThreadId &&
      !this.sessions.has(e.data.providerThreadId)
    ) {
      this.sessions.set(e.data.providerThreadId, { snapshots: [], since: at });
    }
    switch (e.type) {
      case "client/turn/requested":
        this.model = e.data.execution?.model || this.model;
        break;
      case "provider/modelFallback":
        this.model = e.data.fallbackModel;
        if (turn) turn.model = this.model;
        break;
      case "turn/started": {
        const span = { start: at, end: at, model: this.model, state: "running" };
        this.running.set(turnId, span);
        this.turns.push(span);
        break;
      }
      case "turn/completed":
        if (turn) {
          turn.end = at;
          turn.state = e.data.status;
          this.running.delete(turnId);
        }
        // An unmatched start alone is not evidence that the tool ran until turn end.
        for (const [key, tool] of this.opened) {
          if (key.startsWith(turnId + "/")) {
            tool.end = tool.start;
            tool.state = "unfinished";
            this.opened.delete(key);
          }
        }
        break;
      case "thread/tokenUsage/updated": {
        const session = this.sessions.get(e.data.providerThreadId);
        if (!session) break;
        const { total, last } = e.data.tokenUsage;
        session.snapshots.push({
          total: normalize(total),
          last: normalize(last),
          at,
          model: turn?.model || this.model,
          start: turn?.start ?? at,
        });
        break;
      }
      case "item/started":
      case "item/backgroundTask/progress":
      case "item/backgroundTask/completed":
      case "item/delegation/completed":
      case "item/completed": {
        const item = e.data.item;
        if (item.type === "agentMessage") {
          for (const match of item.text.matchAll(/::workflow-preview\{run="([\w-]+)"\}/g))
            this.runIds.add(match[1]);
          break;
        }
        if (item.type === "toolCall" && item.tool.endsWith("bb_workflow_run") && item.result) {
          const value = typeof item.result === "string" ? item.result : JSON.stringify(item.result);
          const id = value.replaceAll('\\"', '"').match(/"runId"\s*:\s*"([\w-]+)"/)?.[1];
          if (id) this.runIds.add(id);
        }
        const label =
          item.type === "toolCall"
            ? item.tool.slice(0, 100)
            : item.type === "backgroundTask"
              ? item.workflowName || item.taskType
              : toolNames[item.type];
        if (!label) break;
        // Background completions arrive in thread scope, sometimes after a new turn.
        const key =
          (item.type === "backgroundTask" || item.type === "delegation" ? "async" : turnId) + "/" + item.id;
        if (item.type === "contextCompaction") {
          // Claude may emit a fresh start id every 30s during a single compaction.
          const previous = [...this.opened].find(
            ([k, t]) => k.startsWith(turnId + "/") && t.name === label,
          );
          if (previous && previous[0] !== key) {
            this.opened.delete(previous[0]);
            this.opened.set(key, previous[1]);
          }
        }
        let tool = this.opened.get(key);
        if (!tool) {
          tool = { name: label, start: at, end: at, state: "running" };
          this.tools.push(tool);
          this.opened.set(key, tool);
        }
        if (e.type.endsWith("/completed")) {
          tool.end = at;
          tool.state = "status" in item ? item.status : "completed";
          this.opened.delete(key);
        }
        if (item.type === "backgroundTask" && (item.workflow || item.workflowName)) {
          const prev = this.nativeRuns.get(key);
          const snapshotSeq = item.workflow ? e.seq : prev?.snapshotSeq;
          this.nativeRuns.set(key, {
            id: item.id,
            name: item.workflowName || prev?.name || "Provider workflow",
            owner: e.threadId,
            start: tool.start,
            end: at,
            status: item.taskStatus,
            workers: [],
            ...(snapshotSeq && { snapshotSeq }),
            phases: item.workflow?.phases.map((p) => p.title) ?? prev?.phases ?? [],
            steps:
              item.workflow?.agents.map((a) => ({
                index: a.index,
                model: a.model,
                label: a.label,
                phase: a.phaseTitle ?? item.workflow?.phases.find((p) => p.index === a.phaseIndex)?.title ?? null,
                cached: a.cached,
                childThreadId: null,
                status: a.state,
                providerRetryAttempts: Math.max(0, a.attempt - 1),
                createdAt: a.queuedAt ?? tool.start,
                startedAt: a.startedAt ?? null,
                finishedAt: a.startedAt && a.durationMs != null ? a.startedAt + a.durationMs : null,
                ...(a.tokens != null ? { reportedTokens: a.tokens } : {}),
              })) ??
              prev?.steps ??
              [],
          });
        }
        break;
      }
    }
  }

  finish(active: boolean, now: number) {
    for (const run of this.nativeRuns.values()) {
      if (active && ["running", "pending"].includes(run.status)) run.end = now;
    }
    for (const span of [...this.running.values(), ...this.opened.values()]) {
      span.end = Math.max(span.start, active ? now : this.lastAt);
      if (!active) span.state = "unfinished";
    }
  }
}

export function sessionCalls(session: Session, records: Call[], provider: string, fork: boolean) {
  const fallback: Call[] = [];
  const latest = session.snapshots.at(-1);
  if (records.length) {
    // When a journal is truncated, preserve an unallocated balance without
    // counting both the provider records and bb's cumulative counter.
    const logged = sumTokens(records.map((r) => r.tokens));
    if (!fork && latest && latest.total.total > logged.total) {
      records = [...records, aggregate(remainder(latest.total, logged), latest.at)];
    }
    return records;
  }
  let previous: Tokens | undefined;
  let previousAt = 0;
  for (const { total, last, at, model, start } of session.snapshots) {
    if (previous?.total === total.total) continue;
    if (previous && total.total < previous.total) previous = undefined;
    const delta = previous ? remainder(total, previous) : total;
    // A snapshot can cover many compacted requests. Only an individual
    // Codex increment can be attributed to a single response.
    if (delta.total > last.total && !(fork && !previous)) {
      fallback.push(aggregate(remainder(delta, last), at));
    }
    if (last.total) {
      const individual = provider === "codex" && last.total <= delta.total;
      const from = Math.max(previousAt, start);
      fallback.push({
        model: model || provider,
        start: delta.total > last.total ? at : Math.min(from, at),
        end: at,
        tokens: last.total > delta.total ? delta : last,
        source: individual ? "bb" : "aggregate",
        action: individual ? "Response" : "Turn total",
      });
    }
    previous = total;
    previousAt = at;
  }
  return fallback;
}

function aggregate(tokens: Tokens, at: number): Call {
  return {
    source: "aggregate",
    start: at,
    end: at,
    model: "Unattributed",
    action: "Earlier usage",
    tokens,
  };
}
