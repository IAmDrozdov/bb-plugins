// Thread events shaped like the ones bb 0.52 records for Claude Code background tasks.
import type { RawEvent } from "../events";

export const SESSION = "11111111-2222-4333-8444-555555555555";
export const OUTPUT_DIR = `/private/tmp/claude-501/-Users-me-repo/${SESSION}/tasks`;

let seq = 100;
const event = (type: string, item: Record<string, unknown>, createdAt = 1_797_520_000_000 + seq): RawEvent => ({
  seq: ++seq,
  type,
  createdAt,
  data: { providerThreadId: SESSION, item },
});

export function commandEvents(itemId = "t-i157", familyId = "b00000001") {
  const parentId = `${itemId}-call`;
  const started = event("item/started", {
    type: "backgroundTask",
    id: itemId,
    familyId,
    taskType: "local_bash",
    description: "Print a line every few seconds",
    status: "pending",
    taskStatus: "running",
    skipTranscript: false,
    foreground: false,
    stoppable: true,
    parentToolCallId: parentId,
  });
  const parent = event("item/completed", {
    type: "commandExecution",
    id: parentId,
    command: "for i in $(seq 1 100); do echo line $i; sleep 3; done",
    status: "completed",
    aggregatedOutput: `Command running in background with ID: ${familyId}. Output is being written to: ${OUTPUT_DIR}/${familyId}.output. You will be notified when it completes.`,
    exitCode: 0,
  });
  const completed = event("item/backgroundTask/completed", {
    type: "backgroundTask",
    id: itemId,
    familyId,
    taskType: "local_bash",
    description: "Print a line every few seconds",
    status: "completed",
    taskStatus: "completed",
    skipTranscript: false,
    foreground: false,
    summary: 'Background command "Print a line every few seconds" completed (exit code 3)',
    outputFile: `${OUTPUT_DIR}/${familyId}.output`,
    parentToolCallId: parentId,
  });
  return { started, parent, completed, parentId };
}

export function agentEvents(itemId = "t-i251", familyId = "a0000000000000001") {
  const parentId = `${itemId}-delegation`;
  const delegation = event("item/started", {
    type: "delegation",
    id: parentId,
    childRef: "toolu_01",
    label: "Independent check",
    status: "pending",
    background: true,
    presentation: { label: { pending: "Running subagent", completed: "Subagent finished" }, icon: { glyph: "UserRound" }, detail: "reviewer agent" },
  });
  const started = event("item/started", {
    type: "backgroundTask",
    id: itemId,
    familyId,
    taskType: "local_agent",
    description: "Independent check",
    status: "pending",
    taskStatus: "running",
    skipTranscript: false,
    foreground: false,
    stoppable: true,
    parentToolCallId: parentId,
  });
  const completed = event("item/backgroundTask/completed", {
    type: "backgroundTask",
    id: itemId,
    familyId,
    taskType: "local_agent",
    description: "Independent check",
    status: "interrupted",
    taskStatus: "stopped",
    skipTranscript: false,
    foreground: false,
    usage: { totalTokens: 80000, toolUses: 20, durationMs: 390000 },
    outputFile: `${OUTPUT_DIR}/${familyId}.output`,
    parentToolCallId: parentId,
  });
  return { delegation, started, completed, parentId };
}

export function noise(count: number): RawEvent[] {
  return Array.from({ length: count }, (_, index) =>
    event("item/started", { type: "commandExecution", id: `noise-${seq}-${index}`, command: "ls", status: "pending" }),
  );
}
