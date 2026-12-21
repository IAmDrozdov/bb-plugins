import type { Sdk, Row } from "./history";
import type { AgentRequest, AgentDetails } from "./schema";
import { sessionId } from "./host-contract";

import type { z } from "zod";
import type { hostContract } from "./host-contract";
type Lookup = z.infer<typeof hostContract.workflowAgent.input>;

function match(event: Row, request: AgentRequest) {
  if (
    event.type !== "item/backgroundTask/progress" &&
    event.type !== "item/backgroundTask/completed" &&
    event.type !== "item/started" &&
    event.type !== "item/completed"
  )
    return;
  const { item, providerThreadId } = event.data;
  if (item.type !== "backgroundTask" || !item.workflow || item.taskType !== "local_workflow") return;
  const { target, label } = request;
  const { agents, phases } = item.workflow;
  const phaseOf = (agent: (typeof agents)[number]) =>
    agent.phaseTitle ?? phases.find((p) => p.index === agent.phaseIndex)?.title ?? null;
  if (
    target.kind === "snapshot"
      ? item.id !== target.itemId || event.seq !== target.seq
      : (item.workflowName ?? item.description) !== target.name
  )
    return;
  const agent =
    target.kind === "snapshot"
      ? agents.find((a) => a.index === target.index && a.label === label)
      : agents.filter((a) => a.label === label && phaseOf(a) === target.phase)[target.occurrence];
  if (!agent) return;
  const preview: AgentDetails = {
    status: agent.state,
    cached: agent.cached,
    ...(agent.tokens != null && { reported: agent.tokens }),
    ...(agent.error && { error: agent.error }),
    ...(agent.promptPreview && { input: agent.promptPreview, inputPreview: true }),
    ...(agent.resultPreview && { output: agent.resultPreview, outputPreview: true }),
  };
  const lookup =
    item.familyId && providerThreadId && sessionId.safeParse(providerThreadId).success
      ? {
          id: providerThreadId,
          taskId: item.familyId,
          index: agent.index,
          label,
          phase: phaseOf(agent),
          ...(agent.startedAt != null && { startedAt: agent.startedAt }),
        }
      : null;
  return { preview, lookup };
}

async function resolve(sdk: Sdk, request: AgentRequest, signal: AbortSignal) {
  const { threadId, target } = request;
  if (target.kind === "snapshot") {
    const [event] = await sdk.threads.events.list({ threadId, afterSeq: target.seq - 1, limit: 1, signal });
    return event && match(event, request);
  }
  const { backgroundTasks } = await sdk.threads.experimental_backgroundTasks.list({ threadId, signal });
  const pending = new Set(
    backgroundTasks.filter((t) => t.taskType === "local_workflow").map((t) => t.itemId),
  );
  // Look at the latest snapshot of each active task only. Never guess between identical cards.
  const matches = [];
  let beforeSeq: number | undefined;
  for (let page = 0; pending.size && page < 10; page++) {
    const events = await sdk.threads.events.list({
      threadId,
      order: "desc",
      types: ["item/backgroundTask/progress"],
      beforeSeq,
      limit: 20,
      signal,
    });
    for (const event of events) {
      if (event.type !== "item/backgroundTask/progress" || !pending.delete(event.data.item.id)) continue;
      const found = match(event, request);
      if (found) matches.push(found);
    }
    if (events.length < 20) break;
    beforeSeq = events.at(-1)?.seq;
  }
  return matches.length === 1 ? matches[0] : undefined;
}

export async function readAgent(
  sdk: Sdk,
  request: AgentRequest,
  signal: AbortSignal,
  read: (query: Lookup, hostId: string) => Promise<Pick<AgentDetails, "input" | "output" | "tokens">>,
): Promise<AgentDetails | null> {
  const found = await resolve(sdk, request, signal);
  if (!found) return null;
  const { preview, lookup } = found;
  if (!lookup) return preview;
  try {
    for (const archived of [false, true]) {
      const [thread] = await sdk.threads.list({
        threadIds: [request.threadId],
        archived,
        includeHidden: true,
        limit: 1,
        signal,
      });
      if (!thread) continue;
      if (thread.providerId !== "claude-code" || !thread.environmentHostId) break;
      const detail = await read(lookup, thread.environmentHostId);
      return {
        ...preview,
        ...(detail.input && { input: detail.input, inputPreview: false }),
        ...(detail.output && { output: detail.output, outputPreview: false }),
        ...(detail.tokens && { tokens: detail.tokens }),
      };
    }
  } catch {
    signal.throwIfAborted();
  }
  return preview;
}
