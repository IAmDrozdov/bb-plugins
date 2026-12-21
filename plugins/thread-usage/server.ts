import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { eventTypes, History, sessionCalls, type Sdk } from "./history";
import { hostContract, sessionId } from "./host-contract";
import { readAgent } from "./agent-read";
import { agentDetails, agentRequest, report, runView, type Call, type Thread, type Workflow } from "./schema";

type Info = Awaited<ReturnType<Sdk["threads"]["list"]>>[number];
type ReadSession = (
  provider: "codex" | "claude-code",
  id: string,
  since: number,
  hostId: string,
  completed: boolean,
) => Promise<{ calls: Call[]; partial: boolean }>;

export const rpcContract = defineRpcContract({
  usage: {
    input: z.object({ threadId: z.string().trim().min(1).max(160) }).strict(),
    output: report,
  },
});

// Message text is fetched only by the detail view. Keep it out of the usage report and CLI discovery.
export const detailContract = defineRpcContract({
  agent: { input: agentRequest, output: agentDetails.nullable() },
});

async function batch<T>(items: T[], fn: (item: T) => Promise<void>) {
  let index = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, items.length) }, async () => {
      while (index < items.length) await fn(items[index++]);
    }),
  );
}

async function readThread(sdk: Sdk, info: Info, read: ReadSession, signal: AbortSignal) {
  const h = new History();
  const notes: string[] = [];
  const active = !["idle", "error"].includes(info.status);
  const provider = info.providerId;
  let afterSeq = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const page = await sdk.threads.events.list({
        threadId: info.id,
        types: eventTypes,
        afterSeq,
        limit: 100,
        signal,
      });
      if (!page.length) break;
      for (const e of page) h.ingest(e);
      const next = page[page.length - 1].seq;
      if (next <= afterSeq) throw new Error("Non-advancing event cursor");
      afterSeq = next;
      if (page.length < 100) break;
    }
  } catch {
    signal.throwIfAborted();
    notes.push("Some events could not be loaded.");
  }
  h.finish(active, Date.now());
  const calls: Call[] = [];
  for (const [id, session] of h.sessions) {
    let records: Call[] = [];
    if (
      (provider === "codex" || provider === "claude-code") &&
      info.environmentHostId &&
      sessionId.safeParse(id).success
    ) {
      try {
        const result = await read(provider, id, info.createdAt, info.environmentHostId, !active);
        records = result.calls;
        if (result.partial) notes.push("Some journal entries could not be read.");
      } catch {
        signal.throwIfAborted();
        notes.push("Provider journal unavailable on this machine.");
      }
    }
    if (!records.length && session.snapshots.length)
      notes.push("Using saved bb counters. Per-call data may be incomplete.");
    calls.push(...sessionCalls(session, records, provider, info.originKind === "fork"));
  }
  if (!calls.length && h.turns.length) notes.push("No token counters available yet.");
  calls.sort((a, b) => a.end - b.end);
  const thread: Thread = {
    id: info.id,
    title: info.title || info.titleFallback || info.id,
    parent: info.parentThreadId ?? info.lifecycleOwnerThreadId,
    provider,
    archived: info.archivedAt !== null,
    hidden: info.visibility === "hidden",
    status: info.status,
    turns: h.turns,
    tools: h.tools,
    calls,
    notes: [...new Set(notes)],
  };
  return { thread, runIds: h.runIds, native: [...h.nativeRuns.values()] };
}

// Workflow workers use lifecycleOwnerThreadId, not parentThreadId. The plugin also
// keeps previous attempts as hidden, archived workers. Resolve each thread once.
async function workers(sdk: Sdk, projectId: string, signal: AbortSignal) {
  const found: Info[] = [];
  for (const archived of [false, true]) {
    for (let offset = 0; ; offset += 100) {
      const page = await sdk.threads.list({
        projectId,
        originPluginId: "workflows",
        archived,
        includeHidden: true,
        limit: 100,
        offset,
        signal,
      });
      found.push(...page);
      if (page.length < 100) break;
    }
  }
  return found;
}

async function loadRuns(
  sdk: Sdk,
  info: Info,
  ids: Set<string>,
  known: Map<string, string[]>,
  signal: AbortSignal,
  notes: string[],
) {
  const result = new Map<string, Workflow>();
  const rpc = (runId: string | null) =>
    sdk.plugins.callRpc({
      pluginId: "workflows",
      method: "workflowRunView",
      input: { threadId: info.id, runId },
      outputSchema: z.object({ run: runView.nullable() }),
      signal,
    });
  const add = (view: z.infer<typeof runView>) => {
    const steps = [...view.unphasedCalls, ...view.phases.flatMap((p) => p.calls)].sort(
      (a, b) => a.index - b.index,
    );
    const workerIds = new Set(known.get(view.id));
    for (const s of steps) if (s.childThreadId && !s.cached) workerIds.add(s.childThreadId);
    result.set(view.id, {
      id: view.id,
      owner: info.id,
      status: view.status,
      name: view.name,
      start: view.startedAt ?? view.createdAt,
      end: view.finishedAt ?? Date.now(),
      phases: view.phases.map((p) => p.title),
      steps,
      workers: [...workerIds],
    });
  };
  if (info.activity.activeWorkflowCount) {
    try {
      const active = await sdk.plugins.callRpc({
        pluginId: "workflows",
        method: "workflowActiveRuns",
        input: { threadId: info.id },
        outputSchema: z.object({ runs: z.array(runView) }),
        signal,
      });
      active.runs.forEach(add);
    } catch {
      notes.push("Active workflow details unavailable.");
    }
  }
  // Also look up the latest run for CLI launches without a preview directive.
  if (info.originPluginId !== "workflows") {
    try {
      const { run } = await rpc(null);
      if (run) add(run);
    } catch {
      signal.throwIfAborted();
    }
  }
  for (const id of ids) {
    if (result.has(id)) continue;
    try {
      const { run } = await rpc(id);
      if (run) add(run);
    } catch {
      signal.throwIfAborted();
    }
    if (!result.has(id)) {
      notes.push("Details for workflow " + id + " are unavailable.");
      const retained = known.get(id) ?? [];
      if (retained.length)
        result.set(id, {
          id,
          name: id,
          owner: info.id,
          phases: [],
          status: "unavailable",
          steps: [],
          workers: retained,
          start: 0,
          end: 0,
        });
    }
  }
  return [...result.values()];
}

export async function collect(sdk: Sdk, root: string, read: ReadSession, signal: AbortSignal) {
  const notes: string[] = [],
    workflows: Workflow[] = [];
  const threads = new Map<string, Thread>();
  const projectWorkers = new Map<string, Info[]>();
  let queue = [root];
  while (queue.length) {
    signal.throwIfAborted();
    const ids = new Set(queue);
    for (let i = 0; i < queue.length; i += 200) {
      const tree = await sdk.threads.experimental_listDescendants({
        threadIds: queue.slice(i, i + 200),
        includeHidden: true,
        includeArchived: true,
        signal,
      });
      for (const row of tree.threads) for (const id of row.descendantIds) if (!threads.has(id)) ids.add(id);
    }
    const selected = [...ids];
    const rows = new Map<string, Info>();
    for (let i = 0; i < selected.length; i += 100) {
      const chunk = selected.slice(i, i + 100);
      for (const archived of [false, true]) {
        const missing = chunk.filter((id) => !rows.has(id));
        if (!missing.length) break;
        const list = await sdk.threads.list({
          threadIds: missing,
          archived,
          includeHidden: true,
          limit: 100,
          signal,
        });
        for (const info of list) rows.set(info.id, info);
      }
    }
    if (!threads.has(root) && !rows.has(root)) throw new Error("Thread unavailable");
    if (rows.size < ids.size) notes.push("Some child threads are no longer available.");
    for (const info of rows.values()) {
      if (!projectWorkers.has(info.projectId)) {
        const linked = await workers(sdk, info.projectId, signal).catch(() => {
          notes.push("Workflow worker discovery is incomplete.");
          return [];
        });
        projectWorkers.set(info.projectId, linked);
      }
    }
    const linked = [...projectWorkers.values()]
      .flat()
      .filter((w) => w.lifecycleOwnerThreadId && rows.has(w.lifecycleOwnerThreadId));
    const known = new Map<string, string[]>();
    const runIds = new Map<string, Set<string>>();
    for (let i = 0; i < linked.length; i += 200) {
      const group = linked.slice(i, i + 200);
      const meta = await sdk.threads
        .experimental_listPluginMetadata({
          pluginId: "workflows",
          threadIds: group.map((w) => w.id),
          signal,
        })
        .catch(() => ({ threads: [] }));
      for (const { threadId, metadata } of meta.threads) {
        const owner = group.find((w) => w.id === threadId)?.lifecycleOwnerThreadId;
        if (!owner || typeof metadata.runId !== "string") continue;
        const runs = runIds.get(owner) ?? new Set<string>();
        runIds.set(owner, runs.add(metadata.runId));
        known.set(metadata.runId, [...(known.get(metadata.runId) ?? []), threadId]);
      }
    }
    await batch([...rows.values()], async (info) => {
      const data = await readThread(sdk, info, read, signal);
      threads.set(info.id, data.thread);
      for (const id of runIds.get(info.id) ?? []) data.runIds.add(id);
      workflows.push(
        ...data.native,
        ...(await loadRuns(sdk, info, data.runIds, known, signal, data.thread.notes)),
      );
    });
    const children = [...linked.map((w) => w.id), ...workflows.flatMap((w) => w.workers)];
    queue = [...new Set(children)].filter((id) => !threads.has(id) && !ids.has(id));
    // Missing worker ids should not be retried on later passes.
    for (const run of workflows) run.workers = run.workers.filter((id) => !ids.has(id) || threads.has(id));
  }
  for (const run of workflows) {
    if (run.status !== "unavailable") continue;
    const turns = run.workers.flatMap((id) => threads.get(id)?.turns ?? []);
    if (turns.length) {
      run.start = Math.min(...turns.map((t) => t.start));
      run.end = Math.max(...turns.map((t) => t.end));
    }
  }
  const childrenByParent = new Map<string, Thread[]>();
  for (const thread of threads.values()) {
    if (!thread.parent) continue;
    const siblings = childrenByParent.get(thread.parent) ?? [];
    siblings.push(thread);
    childrenByParent.set(thread.parent, siblings);
  }
  const sorted: Thread[] = [];
  const visit = (id: string) => {
    const t = threads.get(id);
    if (!t) return;
    threads.delete(id);
    sorted.push(t);
    const children = childrenByParent.get(id) ?? [];
    children
      .sort((a, b) => (a.turns[0]?.start ?? 0) - (b.turns[0]?.start ?? 0))
      .forEach((c) => visit(c.id));
  };
  visit(root);
  for (const id of threads.keys()) visit(id);
  return {
    threads: sorted,
    workflows: workflows.sort((a, b) => a.start - b.start),
    notes: [...new Set(notes)],
    at: Date.now(),
  };
}

export default function plugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: hostContract });
  bb.rpc.register(detailContract, {
    agent(input, { experimental_signal: signal }) {
      return readAgent(bb.sdk, input, signal, (query, hostId) => host.call("workflowAgent", query, { hostId, signal }));
    },
  });
  bb.rpc.register(
    rpcContract,
    {
      usage({ threadId }, { experimental_signal: signal }) {
        return collect(
          bb.sdk,
          threadId,
          (provider, id, since, hostId, completed) =>
            host.call("session", { provider, id, since, completed }, { hostId, signal }),
          signal,
        );
      },
    },
    {
      experimental_discoverable: true,
      experimental_description: "Inspect thread timings, workflow steps and token usage.",
    },
  );
}
