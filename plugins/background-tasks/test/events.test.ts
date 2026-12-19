import { describe, expect, it } from "vitest";
import { firstLine, readEnd, readParent, readProgressOutput, readStart, stateOf } from "../events";
import { kindOf } from "../shared";
import { agentEvents, commandEvents, OUTPUT_DIR, SESSION } from "./fixtures";

describe("bb events of a background task", () => {
  it("reads a command's start, its full text and the output file its tool call names", () => {
    const { started, parent, parentId } = commandEvents();
    const start = readStart(started, "t-i157");
    expect(start).toMatchObject({ kind: "command", familyId: "b00000001", sessionId: SESSION, parentToolCallId: parentId, startedAt: started.createdAt });
    expect(readStart(started, "other")).toBeNull();
    expect(readParent(parent, parentId)).toEqual({
      command: "for i in $(seq 1 100); do echo line $i; sleep 3; done",
      outputPath: `${OUTPUT_DIR}/b00000001.output`,
      cwd: null,
      agentLabel: null,
    });
  });

  it("reads the exit code and the output file from the end event", () => {
    const { completed } = commandEvents();
    expect(readEnd(completed, "t-i157")).toMatchObject({ state: "completed", exitCode: 3, outputFile: `${OUTPUT_DIR}/b00000001.output` });
    expect(readEnd(completed, "t-other")).toBeNull();
  });

  it("reads an agent's label from the delegation that started it, and a stop as stopped", () => {
    const { delegation, started, completed, parentId } = agentEvents();
    expect(readStart(started, "t-i251")?.kind).toBe("agent");
    expect(readParent(delegation, parentId)).toEqual({ command: null, outputPath: null, cwd: null, agentLabel: "reviewer agent" });
    expect(readEnd(completed, "t-i251")).toMatchObject({ state: "stopped", exitCode: null, usage: { toolUses: 20 } });
  });

  it("ignores workflows and unknown task kinds", () => {
    expect(kindOf("local_workflow")).toBeNull();
    expect(kindOf("local_script")).toBeNull();
    expect(kindOf("local_subagent")).toBe("agent");
    const { started } = commandEvents("t-wf");
    const data = started.data as { item: Record<string, unknown> };
    expect(readStart({ ...started, data: { ...data, item: { ...data.item, taskType: "local_workflow" } } }, "t-wf")).toBeNull();
  });

  it("maps task statuses", () => {
    expect(stateOf("running")).toBe("running");
    expect(stateOf("killed")).toBe("stopped");
    expect(stateOf("failed")).toBe("failed");
    expect(stateOf("something-new")).toBe("unknown");
  });

  it("takes an output file from a progress event", () => {
    const { completed } = agentEvents("t-p");
    expect(readProgressOutput({ ...completed, type: "item/backgroundTask/progress" }, "t-p")).toBe(`${OUTPUT_DIR}/a0000000000000001.output`);
  });

  it("shortens a description to its first line", () => {
    expect(firstLine("cd /x; python3 - <<'E'\nimport y\nE")).toBe("cd /x; python3 - <<'E'");
    expect(firstLine("x".repeat(200), 10)).toBe("xxxxxxxxx…");
  });
});
