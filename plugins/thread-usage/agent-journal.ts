import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { z } from "zod";
import type { hostContract } from "./host-contract";
import { parseSession } from "./sessions";
import { sumTokens } from "./metrics";

type Query = z.infer<typeof hostContract.workflowAgent.input>;
const runName = /^wf_[\w-]{1,100}$/;
const agentName = /^[\w-]{1,100}$/;
const MB = 1024 * 1024;
const clip = (value: string) => (value.length > 64000 ? value.slice(0, 64000) + "\n… (truncated)" : value);

// Read only regular files in this session. A workflow log may be half a line into a write.
async function text(path: string, limit: number, signal: AbortSignal) {
  signal.throwIfAborted();
  try {
    if ((await realpath(path)) !== path) return;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > limit) return;
      const buffer = Buffer.alloc(stat.size);
      const { bytesRead } = await file.read(buffer);
      return buffer.toString("utf8", 0, bytesRead);
    } finally {
      await file.close();
    }
  } catch {
    signal.throwIfAborted();
  }
}

function json(line: string) {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

async function findRun(base: string, query: Query, signal: AbortSignal) {
  // While running, the launch record may be the only link between a task and a journal.
  const source = await text(base + ".jsonl", 32 * MB, signal);
  for (const line of source?.split("\n") ?? []) {
    if (!line.includes(query.taskId)) continue;
    const row = json(line);
    const launch = row?.toolUseResult;
    if (
      row?.type === "user" &&
      row.sessionId === query.id &&
      launch?.taskType === "local_workflow" &&
      launch.taskId === query.taskId &&
      typeof launch.runId === "string" &&
      runName.test(launch.runId)
    )
      return launch.runId as string;
  }
  // Old sessions can lose the launch record after compaction.
  const folder = join(base, "workflows");
  if ((await realpath(folder).catch(() => null)) !== folder) return;
  const files = (await readdir(folder)).filter(
    (file) => file.endsWith(".json") && runName.test(file.slice(0, -5)),
  );
  for (const file of files.slice(0, 40)) {
    const run = json((await text(join(folder, file), 4 * MB, signal)) ?? "");
    if (run?.taskId === query.taskId && run.runId + ".json" === file) return file.slice(0, -5);
  }
}

export async function readJournal(file: string, query: Query, signal: AbortSignal) {
  const base = (await realpath(file)).slice(0, -6);
  const runId = await findRun(base, query, signal);
  if (!runId) return {};
  const run = json((await text(join(base, "workflows", runId + ".json"), 8 * MB, signal)) ?? "");
  const folder = join(base, "subagents", "workflows", runId);
  const journal = await text(join(folder, "journal.jsonl"), 12 * MB, signal);
  const rows = journal?.split("\n").map(json).filter(Boolean) ?? [];
  const step =
    Array.isArray(run?.workflowProgress) &&
    run.workflowProgress.find(
      (a: { type: string; index: number }) => a?.type === "workflow_agent" && a.index === query.index,
    );
  let agentId: unknown;
  if (step) {
    if (
      run.taskId !== query.taskId ||
      step.label !== query.label ||
      (step.startedAt != null && query.startedAt != null && step.startedAt !== query.startedAt)
    )
      return {};
    agentId = step.agentId;
  } else {
    const candidates = rows.filter(
      (r) => r.type === "started" && r.label === query.label && (r.phase ?? null) === query.phase,
    );
    if (candidates.length === 1) agentId = candidates[0].agentId;
  }
  if (typeof agentId !== "string" || !agentName.test(agentId)) return {};
  const result = rows.reverse().find((r) => r.type === "result" && r.agentId === agentId);
  const output =
    result && "result" in result
      ? clip(typeof result.result === "string" ? result.result : JSON.stringify(result.result, null, 2))
      : undefined;
  const source = await text(join(folder, "agent-" + agentId + ".jsonl"), 12 * MB, signal);
  if (!source) return output ? { output } : {};
  const lines = source.split("\n");
  let input: string | undefined;
  for (const line of lines) {
    const row = json(line);
    if (row?.type !== "user" || row.sessionId !== query.id || row.agentId !== agentId) continue;
    const content = row.message?.content;
    if (typeof content === "string") input = clip(content);
    else if (Array.isArray(content))
      input = clip(
        content
          .filter((c) => c?.type === "text" && typeof c.text === "string")
          .map((c) => c.text)
          .join("\n"),
      );
    break;
  }
  const { calls } = await parseSession(lines, "claude-code", query.id, 0);
  return {
    ...(input && { input }),
    ...(output && { output }),
    ...(calls.length > 0 && { tokens: sumTokens(calls.map((c) => c.tokens)) }),
  };
}
