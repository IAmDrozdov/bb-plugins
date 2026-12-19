import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import type { RawEvent } from "../events";
import plugin from "../server";
import { agentEvents, commandEvents, noise, OUTPUT_DIR, SESSION } from "./fixtures";

type Listed = { itemId: string; taskType: string; description: string; taskStatus: string; stoppable: boolean };
interface ListArgs {
  types?: readonly string[];
  order?: "asc" | "desc";
  afterSeq?: number;
  beforeSeq?: number;
  limit?: number;
}

/** A thread whose stored events and running tasks the fake SDK serves. */
function setup(events: RawEvent[], running: Listed[], hostCalls: { method: string; input: unknown }[] = []) {
  const stops: unknown[] = [];
  const pages: ListArgs[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "background-tasks",
    sdk: {
      threads: {
        list: async () => [{ id: "thr_1", environmentHostId: "host_1", environmentPath: "/Users/me/repo" }],
        storageLocation: async () => ({ hostId: "host_1", storageRootPath: "/bb/thread-storage/thr_1" }),
        events: {
          list: async (args: ListArgs) => {
            pages.push(args);
            const seq = (event: RawEvent) => Number(event.seq);
            let rows = events.filter((event) => !args.types || args.types.includes(event.type));
            if (args.afterSeq !== undefined) rows = rows.filter((event) => seq(event) > args.afterSeq!);
            if (args.beforeSeq !== undefined) rows = rows.filter((event) => seq(event) < args.beforeSeq!);
            rows.sort((a, b) => (args.order === "desc" ? seq(b) - seq(a) : seq(a) - seq(b)));
            return rows.slice(0, args.limit ?? 100);
          },
        },
        experimental_backgroundTasks: {
          list: async () => ({ backgroundTasks: running }),
          stop: async (args: unknown) => {
            stops.push(args);
            return { ok: true, progress: "complete" };
          },
        },
      },
    } as never,
    experimental_callHostRpc: async ({ method, input }) => {
      hostCalls.push({ method, input });
      if (method === "readFlowFiles") {
        const { paths, wants } = input as { paths: (string | null)[]; wants: { file: number }[] };
        return {
          facts: paths.map((path) => (path === null ? null : { status: "text", path, shown: path, size: 5, modifiedAt: 1, ageMs: 0 })),
          texts: wants.map(({ file }) => ({ mode: "tail", file, chunk: { found: true, text: "done\n", cursor: 5, reset: true, skippedBytes: 0 } })),
        };
      }
      if (method === "readCommandOutput") return { found: true, text: "line 1\n", cursor: 7, reset: true, skippedBytes: 0 };
      return { found: true, prompt: "Check.", steps: [], cursor: { offset: 10, skipPartial: false }, reset: true, skippedBytes: 0 };
    },
  });
  plugin(bb);
  return { harness, stops, pages };
}

const runningCommand: Listed = { itemId: "t-i157", taskType: "local_bash", description: "Print a line every few seconds", taskStatus: "running", stoppable: true };

describe("tasks", () => {
  it("lists a thread's running commands and agents with their start time, and leaves workflows out", async () => {
    const command = commandEvents();
    const agent = agentEvents();
    const { harness } = setup(
      [command.started, command.parent, ...noise(250), agent.delegation, agent.started],
      [
        runningCommand,
        { itemId: "t-i251", taskType: "local_agent", description: "Independent check", taskStatus: "running", stoppable: false },
        { itemId: "wf", taskType: "local_workflow", description: "A workflow", taskStatus: "running", stoppable: true },
      ],
    );
    const result = (await harness.behavior.callRpc("tasks", { threadIds: ["thr_1"] })) as { threads: Record<string, unknown[]> };
    expect(result.threads.thr_1).toEqual([
      { itemId: "t-i157", kind: "command", description: "Print a line every few seconds", startedAt: command.started.createdAt, stoppable: true },
      { itemId: "t-i251", kind: "agent", description: "Independent check", startedAt: agent.started.createdAt, stoppable: false },
    ]);
  });

  it("refuses more threads than one call takes", async () => {
    const { harness } = setup([], []);
    await expect(harness.behavior.callRpc("tasks", { threadIds: Array.from({ length: 41 }, (_, index) => `thr_${index}`) })).rejects.toThrow();
  });
});

describe("view", () => {
  it("reads a running command's output from the file its events name", async () => {
    const command = commandEvents();
    const hostCalls: { method: string; input: unknown }[] = [];
    const { harness } = setup([command.started, command.parent], [runningCommand], hostCalls);
    const view = (await harness.behavior.callRpc("view", { threadId: "thr_1", itemId: "t-i157", cursor: null })) as Record<string, unknown>;
    expect(view.task).toMatchObject({ state: "running", command: "for i in $(seq 1 100); do echo line $i; sleep 3; done", stoppable: true });
    expect(view.output).toMatchObject({ kind: "command", chunk: { text: "line 1\n" } });
    expect(hostCalls).toEqual([{ method: "readCommandOutput", input: { path: `${OUTPUT_DIR}/b00000001.output`, familyId: "b00000001", cursor: null } }]);
  });

  it("shows how a finished command ended", async () => {
    const command = commandEvents();
    const { harness } = setup([command.started, command.parent, command.completed], []);
    const view = (await harness.behavior.callRpc("view", { threadId: "thr_1", itemId: "t-i157", cursor: { kind: "command", offset: 7 } })) as { task: Record<string, unknown> };
    expect(view.task).toMatchObject({ state: "completed", exitCode: 3, stoppable: false, endedAt: command.completed.createdAt });
  });

  it("finds a running agent's transcript by its session and agent ids", async () => {
    const agent = agentEvents();
    const hostCalls: { method: string; input: unknown }[] = [];
    const { harness } = setup(
      [agent.delegation, agent.started],
      [{ itemId: "t-i251", taskType: "local_agent", description: "Independent check", taskStatus: "running", stoppable: true }],
      hostCalls,
    );
    const view = (await harness.behavior.callRpc("view", { threadId: "thr_1", itemId: "t-i251", cursor: null })) as Record<string, unknown>;
    expect(view.task).toMatchObject({ kind: "agent", agentLabel: "reviewer agent" });
    expect(hostCalls[0]).toEqual({ method: "readAgentTranscript", input: { path: null, sessionId: SESSION, familyId: "a0000000000000001", cursor: null } });
  });

  it("answers no task for an id the thread never had", async () => {
    const { harness } = setup(noise(5), []);
    expect(await harness.behavior.callRpc("view", { threadId: "thr_1", itemId: "nope", cursor: null })).toEqual({ task: null, output: null, outputError: null, files: null, flowKey: null });
  });
});

describe("flow", () => {
  const script = (aggregated = "") => {
    const command = commandEvents();
    const item = (command.parent.data as { item: Record<string, unknown> }).item;
    item.command = "bash bench.sh > $BB_THREAD_STORAGE/bench.log 2>&1";
    item.aggregatedOutput = `${item.aggregatedOutput as string}${aggregated}`;
    return command;
  };

  it("takes the recorded command apart, with the thread's folders for its paths", async () => {
    const command = script();
    const { harness } = setup([command.started, command.parent], [runningCommand]);
    const answer = (await harness.behavior.callRpc("flow", { threadId: "thr_1", itemId: "t-i157" })) as { flow: { files: { path: string }[] }; hostId: string };
    expect(answer.hostId).toBe("host_1");
    expect(answer.flow.files.map((file) => file.path)).toEqual(["/bb/thread-storage/thr_1/bench.log", "/Users/me/repo/bench.sh"]);
  });

  it("starts where the session was when bb says so", async () => {
    const command = script("\nSession cwd remains /Users/me/other; directory changes made by the backgrounded command do not apply to subsequent commands.");
    const { harness } = setup([command.started, command.parent], [runningCommand]);
    const answer = (await harness.behavior.callRpc("flow", { threadId: "thr_1", itemId: "t-i157" })) as { flow: { files: { path: string }[] } };
    expect(answer.flow.files[1]!.path).toBe("/Users/me/other/bench.sh");
  });

  it("reads the files the client asks for by number, with paths only from the command", async () => {
    const command = script();
    const hostCalls: { method: string; input: unknown }[] = [];
    const { harness } = setup([command.started, command.parent], [runningCommand], hostCalls);
    const wants = [{ mode: "tail", file: 0, cursor: null }, { mode: "tail", file: 9, cursor: null }];
    const { key: flowKey } = (await harness.behavior.callRpc("flow", { threadId: "thr_1", itemId: "t-i157" })) as { key: string };
    // Numbers from another reading of the command could mean other files.
    expect(await harness.behavior.callRpc("view", { threadId: "thr_1", itemId: "t-i157", cursor: null, wants, flowKey: "old" })).toMatchObject({ files: null, flowKey });
    expect(hostCalls.some((call) => call.method === "readFlowFiles")).toBe(false);
    const view = (await harness.behavior.callRpc("view", { threadId: "thr_1", itemId: "t-i157", cursor: null, wants, flowKey })) as { files: { texts: unknown[] } };
    expect(view.files.texts).toHaveLength(1);
    expect(hostCalls.find((call) => call.method === "readFlowFiles")!.input).toEqual({ paths: ["/bb/thread-storage/thr_1/bench.log", "/Users/me/repo/bench.sh"], wants: [wants[0]] });
    await expect(harness.behavior.callRpc("view", { threadId: "thr_1", itemId: "t-i157", cursor: null, wants: [{ mode: "tail", path: "/etc/passwd", cursor: null }] })).rejects.toThrow();
  });

  it("has no flow for an agent", async () => {
    const agent = agentEvents();
    const { harness } = setup([agent.delegation, agent.started], []);
    expect(await harness.behavior.callRpc("flow", { threadId: "thr_1", itemId: "t-i251" })).toMatchObject({ flow: null });
  });
});

describe("stop", () => {
  it("stops only a running, stoppable task", async () => {
    const { harness, stops } = setup([], [runningCommand, { ...runningCommand, itemId: "fixed", stoppable: false }]);
    expect(await harness.behavior.callRpc("stop", { threadId: "thr_1", itemId: "t-i157" })).toEqual({ stopped: true, message: null });
    expect(await harness.behavior.callRpc("stop", { threadId: "thr_1", itemId: "fixed" })).toMatchObject({ stopped: false });
    expect(await harness.behavior.callRpc("stop", { threadId: "thr_1", itemId: "gone" })).toMatchObject({ stopped: false });
    expect(stops).toEqual([{ threadId: "thr_1", itemId: "t-i157" }]);
  });
});
