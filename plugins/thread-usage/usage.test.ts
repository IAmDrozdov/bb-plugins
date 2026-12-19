import { expect, test } from "vitest";
import { History, normalize, sessionCalls, type Row, type Sdk } from "./history";
import { duration, sumTokens } from "./metrics";
import { parseSession } from "./sessions";
import { collect } from "./server";
import { report } from "./schema";

test("overlapping child threads and nested tools count once", () => {
  expect(
    duration([
      { start: 4, end: 9 },
      { start: 1, end: 6 },
      { start: 2, end: 3 },
      { start: 12, end: 13 },
    ]),
  ).toBe(9);
});

const id = "session";
const stamp = (n: number) => new Date(n).toISOString();
test("Claude blocks share one request and fresh input excludes cache", async () => {
  const assistant = {
    type: "assistant",
    sessionId: id,
    requestId: "req",
    message: {
      model: "opus",
      content: [{ type: "text", text: "private" }],
      usage: {
        input_tokens: 4,
        cache_read_input_tokens: 10,
        cache_creation_input_tokens: 3,
        output_tokens: 8,
      },
    },
  };
  const rows = [
    { type: "user", sessionId: id, timestamp: stamp(1) },
    { ...assistant, timestamp: stamp(10) },
    { ...assistant, timestamp: stamp(11) },
    { ...assistant, requestId: "foreign", sessionId: "different", timestamp: stamp(12) },
  ];
  const result = await parseSession(
    rows.map((r) => JSON.stringify(r)),
    "claude-code",
    id,
    0,
  );
  expect(result.calls).toHaveLength(1);
  expect(result.calls[0]).toMatchObject({
    start: 1,
    end: 11,
    tokens: { input: 17, read: 10, write: 3, output: 8, total: 25 },
  });
  expect(JSON.stringify(result)).not.toContain("private");
});

test("Codex avoids counting token_count and token_usage_record for the same response, excluding inherited records", async () => {
  const usage = {
    input_tokens: 100,
    cached_input_tokens: 80,
    output_tokens: 10,
    reasoning_output_tokens: 3,
    total_tokens: 110,
  };
  const record = {
    type: "token_usage_record",
    payload: { usage, response_id: "abc", thread_id: id, model: "gpt" },
    timestamp: stamp(4),
  };
  const event = {
    type: "event_msg",
    timestamp: stamp(5),
    payload: { type: "token_count", info: { last_token_usage: usage, total_token_usage: usage } },
  };
  const lines = [
    record,
    record,
    event,
    { ...record, payload: { ...record.payload, thread_id: "parent", response_id: "other" } },
  ].map((r) => JSON.stringify(r));
  const result = await parseSession([...lines, "{"], "codex", id, 0);
  expect(result.partial).toBe(true);
  expect(result.calls).toHaveLength(1);
  expect(result.calls[0].tokens).toEqual({
    input: 100,
    read: 80,
    write: 0,
    output: 10,
    reasoning: 3,
    total: 110,
  });
  expect((await parseSession([lines[2], lines[2]], "codex", id, 0)).calls).toHaveLength(1);
});

const tokens = (n: number) =>
  normalize({
    totalTokens: n,
    inputTokens: n - 4,
    outputTokens: 4,
    cachedInputTokens: 0,
    reasoningOutputTokens: 0,
  });
test("compacted history preserves totals without inventing calls or billing fork history", () => {
  const snapshot = { total: tokens(300), last: tokens(100), model: "gpt", at: 9, start: 3 };
  const session = { since: 0, snapshots: [snapshot, snapshot] };
  const fallback = sessionCalls(session, [], "codex", false);
  expect(fallback.map((c) => c.source)).toEqual(["aggregate", "bb"]);
  expect(sumTokens(fallback.map((c) => c.tokens)).total).toBe(300);
  expect(sessionCalls(session, [], "codex", true).map((c) => c.tokens.total)).toEqual([100]);
  expect(sessionCalls(session, [], "claude-code", false).every((c) => c.source === "aggregate")).toBe(true);
  expect(sessionCalls(session, [fallback[1]], "codex", false).map((c) => c.tokens.total)).toEqual([
    100, 200,
  ]);
});

function event(
  type: string,
  createdAt: number,
  data: object = {},
  scope: object = { kind: "turn", turnId: "turn" },
) {
  return { type, createdAt, seq: createdAt, threadId: "root", scope, data } as Row;
}
test("native progress, thread-scoped completions and repeated compaction starts do not inflate time", () => {
  const h = new History();
  const item = {
    id: "bg",
    type: "backgroundTask",
    taskType: "agent",
    workflowName: "Audit",
    taskStatus: "running",
  };
  const compact = { type: "contextCompaction", id: "a" };
  h.ingest(event("turn/started", 1));
  h.ingest(event("item/started", 2, { item }));
  h.ingest(
    event(
      "item/backgroundTask/completed",
      7,
      { item: { ...item, status: "completed", taskStatus: "completed" } },
      { kind: "thread" },
    ),
  );
  h.ingest(event("item/started", 10, { item: compact }));
  h.ingest(event("item/started", 15, { item: { ...compact, id: "b" } }));
  h.ingest(event("item/completed", 17, { item: { ...compact, id: "b" } }));
  h.ingest(event("turn/completed", 30, { status: "completed" }));
  h.finish(false, 40);
  expect(h.tools).toHaveLength(2);
  expect(duration(h.tools)).toBe(12);
  expect([...h.nativeRuns.values()][0]).toMatchObject({ name: "Audit", start: 2, end: 7 });
});

test("reads every page, traverses hidden/archived children and adds a workflow worker only once", async () => {
  const listing = ["root", "child", "grandchild", "worker", "nested"].map((id, i) => ({
    id,
    title: id,
    parentThreadId: [null, "root", "child", null, "worker"][i],
    lifecycleOwnerThreadId: i === 3 ? "child" : null,
    originPluginId: i === 3 ? "workflows" : null,
    visibility: i === 3 ? "hidden" : "visible",
    archivedAt: i === 2 || i === 3 ? 5 : null,
    status: "idle",
    providerId: "codex",
    projectId: "project",
    activity: { activeWorkflowCount: 0 },
  }));
  const read: string[] = [];
  const sdk = {
    threads: {
      experimental_listDescendants: async ({ threadIds, includeHidden, includeArchived }: any) => {
        expect(includeHidden && includeArchived).toBe(true);
        return {
          threads: threadIds.map((id: string) => ({
            threadId: id,
            descendantIds: id === "root" ? ["child", "grandchild"] : ["nested"],
          })),
        };
      },
      list: async ({ threadIds, originPluginId, archived }: any) =>
        listing.filter(
          (t) =>
            (originPluginId ? t.originPluginId === originPluginId : threadIds.includes(t.id)) &&
            !!t.archivedAt === archived,
        ),
      experimental_listPluginMetadata: async () => ({
        threads: [{ threadId: "worker", metadata: { runId: "run" } }],
      }),
      events: {
        list: async ({ threadId, afterSeq }: any) => {
          if (!afterSeq) {
            read.push(threadId);
            return Array.from({ length: 100 }, (_, i) =>
              event("turn/started", i + 1, { providerThreadId: "session" }),
            );
          }
          return [event("turn/completed", 101, { status: "completed" })];
        },
      },
    },
    plugins: {
      callRpc: async ({ input }: any) => ({
        run:
          input.threadId === "child"
            ? {
                id: "run",
                name: "Check",
                status: "succeeded",
                startedAt: 5,
                finishedAt: 20,
                createdAt: 4,
                phases: [
                  {
                    title: "Test",
                    calls: [
                      {
                        index: 0,
                        label: "Review",
                        phase: "Test",
                        model: "gpt",
                        status: "succeeded",
                        cached: false,
                        childThreadId: "worker",
                        providerRetryAttempts: 0,
                        createdAt: 4,
                        startedAt: 5,
                        finishedAt: 20,
                      },
                    ],
                  },
                ],
                unphasedCalls: [],
              }
            : null,
      }),
    },
  } as unknown as Sdk;
  const data = report.parse(
    await collect(sdk, "root", async () => ({ calls: [], partial: false }), new AbortController().signal),
  );
  expect(read.sort()).toEqual(listing.map((t) => t.id).sort());
  expect(data.threads.map((t) => t.id)).toEqual(["root", "child", "grandchild", "worker", "nested"]);
  expect(data.workflows).toHaveLength(1);
  expect(data.workflows[0]).toMatchObject({ owner: "child", workers: ["worker"], phases: ["Test"] });
  expect(data.threads[0].turns.at(-1)?.end).toBe(101);
});
