import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { readJournal } from "./agent-journal";
import { readAgent } from "./agent-read";
import type { Row, Sdk } from "./history";
import { History } from "./history";
import { byAgent, percent } from "./metrics";
import type { AgentRequest } from "./schema";

const id = "00000000-0000-0000-0000-000000000001";
const signal = new AbortController().signal;
const query = { id, taskId: "job", index: 1, label: "Check", phase: "Test" };
const request: AgentRequest = {
  threadId: "parent",
  label: query.label,
  target: { kind: "card", name: "Build", phase: "Test", occurrence: 0 },
};
const event = {
  seq: 10,
  type: "item/backgroundTask/progress",
  createdAt: 100,
  threadId: "parent",
  scope: { kind: "thread" },
  data: {
    providerThreadId: id,
    item: {
      id: "task",
      taskType: "local_workflow",
      type: "backgroundTask",
      workflowName: "Build",
      familyId: "job",
      taskStatus: "running",
      workflow: {
        phases: [{ index: 1, title: "Test" }],
        agents: [1, 2].map((index) => ({
          index,
          phaseIndex: 1,
          label: "Check",
          state: "running",
          model: "example",
          cached: false,
          attempt: 1,
          promptPreview: "Request " + index,
          resultPreview: "Result " + index,
        })),
      },
    },
  },
};
function sdkFor(items = [event]) {
  return {
    threads: {
      experimental_backgroundTasks: {
        list: async () => ({
          backgroundTasks: items.map((e) => ({ taskType: "local_workflow", itemId: e.data.item.id })),
        }),
      },
      events: { list: async () => items },
      list: async () => [{ providerId: "claude-code", environmentHostId: "host" }],
    },
  } as unknown as Sdk;
}

test("a report includes a link to the event, never its prompt or result", async () => {
  const history = new History();
  history.ingest(event as unknown as Row);
  const [run] = history.nativeRuns.values();
  expect(JSON.stringify(run)).not.toMatch(/Request|Result/);
  expect(run.snapshotSeq).toBe(10);
  expect(run.steps[0].phase).toBe("Test");
  const lookup = vi.fn(async () => ({ input: "Full request" }));
  const result = await readAgent(
    sdkFor(),
    { ...request, target: { kind: "snapshot", seq: 10, index: 2, itemId: "task" } },
    signal,
    lookup,
  );
  expect(result).toMatchObject({
    input: "Full request",
    inputPreview: false,
    output: "Result 2",
    outputPreview: true,
  });
  expect(lookup).toHaveBeenCalledWith({ ...query, index: 2 }, "host");
  expect(JSON.parse(JSON.stringify(result))).toStrictEqual(result);
  expect(
    await readAgent(
      sdkFor(),
      { ...request, target: { kind: "snapshot", seq: 11, index: 2, itemId: "task" } },
      signal,
      lookup,
    ),
  ).toBeNull();
});

test("repeated agent names keep their phase and occurrence and ambiguous cards stay closed", async () => {
  const offline = vi.fn(async () => {
    throw Error("offline");
  });
  const result = await readAgent(sdkFor(), request, signal, offline);
  expect(result).toMatchObject({ input: "Request 1", inputPreview: true });
  const other = { ...event, data: { ...event.data, item: { ...event.data.item, id: "task2" } } };
  expect(await readAgent(sdkFor([event, other]), request, signal, offline)).toBeNull();
  expect(offline).toHaveBeenCalledTimes(1);
});

test("read only the selected journal, handle partial lines, deduplicate usage and reject symlinks", async () => {
  const folder = await mkdtemp(join(tmpdir(), "usage-test-"));
  try {
    const runId = "wf_example";
    const file = join(folder, id + ".jsonl");
    const dir = join(folder, id, "subagents", "workflows", runId);
    await mkdir(dir, { recursive: true });
    await writeFile(
      file,
      JSON.stringify({
        type: "user",
        sessionId: id,
        toolUseResult: { taskId: "job", taskType: "local_workflow", runId },
      }),
    );
    const journal = join(dir, "journal.jsonl");
    const agentId = "one";
    const lines = [
      { type: "started", label: "Check", phase: "Test", agentId },
      { type: "result", agentId: "other", result: "unrelated" },
      { type: "result", agentId, result: { passed: true } },
    ];
    await writeFile(journal, lines.map((x) => JSON.stringify(x)).join("\n") + "\n{");
    const records = [
      { type: "user", message: { content: "Sample input" } },
      ...[1, 2].map(() => ({
        type: "assistant",
        requestId: "req",
        message: {
          model: "example",
          usage: { input_tokens: 50, cache_read_input_tokens: 100, output_tokens: 20 },
        },
      })),
    ].map((row) =>
      JSON.stringify({ ...row, sessionId: id, agentId, timestamp: new Date(100).toISOString() }),
    );
    const child = join(dir, "agent-one.jsonl");
    await writeFile(child, records.join("\n"));
    const detail = await readJournal(file, query, signal);
    expect(detail).toMatchObject({
      input: "Sample input",
      output: JSON.stringify({ passed: true }, null, 2),
      tokens: { input: 150, output: 20 },
    });
    await rm(child);
    await symlink(file, child);
    expect(await readJournal(file, query, signal)).toEqual({ output: detail.output });
    await writeFile(journal, JSON.stringify({ ...lines[0], agentId: "../../elsewhere" }));
    expect(await readJournal(file, query, signal)).toEqual({});
    await writeFile(journal, [...lines, lines[0]].map((x) => JSON.stringify(x)).join("\n"));
    expect(await readJournal(file, query, signal)).toEqual({});
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("rounded shares distinguish tiny values from zero and aggregate records are not calls", () => {
  expect(percent(0, 0)).toBe("—");
  expect(percent(0, 100)).toBe("0%");
  expect(percent(1, 10000)).toBe("<0.1%");
  expect(percent(9999, 10000)).toBe(">99.9%");
  expect(percent(1, 3)).toBe("33.3%");
  expect(byAgent([{ agent: "Test", source: "aggregate" } as never])).toEqual([]);
});
