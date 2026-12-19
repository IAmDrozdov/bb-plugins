import { appendFile, mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  agentTranscriptFile,
  commandOutputFile,
  completeLength,
  leadingContinuation,
  LIMITS,
  readAgentChunk,
  readCommandChunk,
  type Roots,
} from "../files";
import { SESSION } from "./fixtures";

let base: string;
let roots: Roots;
let tasks: string;
let subagents: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "bbt-")));
  roots = { tasks: [join(base, "tmp", "claude-501")], projects: join(base, "config", "projects") };
  tasks = join(roots.tasks[0]!, "-Users-me-repo", SESSION, "tasks");
  subagents = join(roots.projects, "-Users-me-repo", SESSION, "subagents");
  await mkdir(tasks, { recursive: true });
  await mkdir(subagents, { recursive: true });
});

describe("which files may be read", () => {
  it("accepts the output file bb named for the task", async () => {
    await writeFile(join(tasks, "b1.output"), "hi\n");
    expect(await commandOutputFile(join(tasks, "b1.output"), "b1", roots)).toEqual({ status: "found", path: join(tasks, "b1.output") });
    expect(await commandOutputFile(join(tasks, "b2.output"), "b2", roots)).toEqual({ status: "missing" });
  });

  it("refuses another task's file, a path outside the tasks folder, and a link that leads out", async () => {
    await writeFile(join(tasks, "b1.output"), "hi\n");
    expect((await commandOutputFile(join(tasks, "b1.output"), "b9", roots)).status).toBe("refused");
    expect((await commandOutputFile(`${tasks}/../tasks/b1.output`, "b1", roots)).status).toBe("refused");
    const outside = join(base, "elsewhere", "tasks");
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "b3.output"), "secret");
    expect((await commandOutputFile(join(outside, "b3.output"), "b3", roots)).status).toBe("refused");
    await writeFile(join(base, "secret.txt"), "secret");
    await symlink(join(base, "secret.txt"), join(tasks, "b4.output"));
    expect((await commandOutputFile(join(tasks, "b4.output"), "b4", roots)).status).toBe("refused");
  });

  it("follows an agent's output link to its transcript, and finds a running agent's transcript by its ids", async () => {
    const transcript = join(subagents, "agent-a1.jsonl");
    await writeFile(transcript, "");
    await symlink(transcript, join(tasks, "a1.output"));
    expect(await agentTranscriptFile({ path: join(tasks, "a1.output"), sessionId: SESSION, familyId: "a1" }, roots)).toEqual({ status: "found", path: transcript });
    expect(await agentTranscriptFile({ path: null, sessionId: SESSION, familyId: "a1" }, roots)).toEqual({ status: "found", path: transcript });
    expect(await agentTranscriptFile({ path: null, sessionId: SESSION, familyId: "a2" }, roots)).toEqual({ status: "missing" });
  });

  it("still finds an ended agent's transcript after the tasks folder was cleaned", async () => {
    const transcript = join(subagents, "agent-a3.jsonl");
    await writeFile(transcript, "");
    expect(await agentTranscriptFile({ path: join(tasks, "a3.output"), sessionId: SESSION, familyId: "a3" }, roots)).toEqual({ status: "found", path: transcript });
  });

  it("refuses an agent link that leads anywhere but that agent's transcript", async () => {
    await writeFile(join(base, "notes.jsonl"), "");
    await symlink(join(base, "notes.jsonl"), join(tasks, "a3.output"));
    expect((await agentTranscriptFile({ path: join(tasks, "a3.output"), sessionId: SESSION, familyId: "a3" }, roots)).status).toBe("refused");
    await writeFile(join(subagents, "agent-a5.jsonl"), "");
    await symlink(join(subagents, "agent-a5.jsonl"), join(tasks, "a4.output"));
    expect((await agentTranscriptFile({ path: join(tasks, "a4.output"), sessionId: SESSION, familyId: "a4" }, roots)).status).toBe("refused");
  });
});

describe("reading a command's output", () => {
  it("refuses a checked file that was swapped for a link afterwards", async () => {
    const outside = join(base, "secret.txt");
    await writeFile(outside, "secret");
    const file = join(tasks, "b9.output");
    await symlink(outside, file);
    await expect(readCommandChunk(file, null)).rejects.toThrow();
  });

  it("starts from the tail, then follows what is appended", async () => {
    const file = join(tasks, "b1.output");
    await writeFile(file, "x".repeat(LIMITS.commandInitial) + "tail\n");
    const first = await readCommandChunk(file, null);
    expect(first).toMatchObject({ found: true, reset: true, skippedBytes: 5 });
    expect(first.text.endsWith("tail\n")).toBe(true);
    await appendFile(file, "more\n");
    expect(await readCommandChunk(file, first.cursor)).toMatchObject({ text: "more\n", reset: false, skippedBytes: 0 });
  });

  it("skips ahead when more came than one read takes, and starts over when the file shrank", async () => {
    const file = join(tasks, "b2.output");
    await writeFile(file, "start\n");
    const first = await readCommandChunk(file, null);
    await appendFile(file, "y".repeat(LIMITS.commandMax + 10));
    const next = await readCommandChunk(file, first.cursor);
    expect(next.skippedBytes).toBe(10);
    expect(next.text).toHaveLength(LIMITS.commandMax);
    await writeFile(file, "new\n");
    expect(await readCommandChunk(file, next.cursor)).toMatchObject({ text: "new\n", reset: true });
  });

  it("never splits a UTF-8 character", async () => {
    const file = join(tasks, "b3.output");
    const bytes = Buffer.from("привет", "utf8");
    await writeFile(file, bytes.subarray(0, 5));
    const first = await readCommandChunk(file, null);
    expect(first.text).toBe("пр");
    expect(first.cursor).toBe(4);
    await writeFile(file, bytes);
    expect((await readCommandChunk(file, first.cursor)).text).toBe("ивет");
    expect(leadingContinuation(bytes.subarray(1))).toBe(1);
    expect(completeLength(bytes.subarray(0, 3))).toBe(2);
    expect(completeLength(Buffer.from("ok"))).toBe(2);
  });
});

describe("reading an agent's transcript", () => {
  const line = (record: unknown) => JSON.stringify(record) + "\n";
  const prompt = line({ type: "user", parentUuid: null, message: { role: "user", content: "Check the ADR." } });
  const call = (id: string) => line({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Read", input: { file_path: `/x/${id}` } }] } });

  it("returns the prompt and the steps of complete lines, holding back a half-written one", async () => {
    const file = join(subagents, "agent-a1.jsonl");
    const half = call("t2");
    await writeFile(file, prompt + call("t1") + half.slice(0, 20));
    const first = await readAgentChunk(file, null);
    expect(first.prompt).toBe("Check the ADR.");
    expect(first.steps).toEqual([{ kind: "tool", id: "t1", tool: "Read", text: "/x/t1" }]);
    await appendFile(file, half.slice(20));
    const next = await readAgentChunk(file, first.cursor);
    expect(next).toMatchObject({ prompt: null, reset: false, steps: [{ kind: "tool", id: "t2" }] });
  });

  it("reads a long transcript from its tail and still finds the prompt", async () => {
    const file = join(subagents, "agent-a2.jsonl");
    const filler = line({ type: "api-request-blob", blob: "z".repeat(LIMITS.agentInitial) });
    await writeFile(file, prompt + filler + call("t9"));
    const chunk = await readAgentChunk(file, null);
    expect(chunk.prompt).toBe("Check the ADR.");
    expect(chunk.steps).toEqual([{ kind: "tool", id: "t9", tool: "Read", text: "/x/t9" }]);
    expect(chunk.skippedBytes).toBeGreaterThan(0);
  });

  it("finds the prompt behind the attachment records Claude Code writes first", async () => {
    const file = join(subagents, "agent-a4.jsonl");
    const queued = line({ type: "attachment", attachment: { type: "queued_command", prompt: "the parent's own prompt" } });
    const reminder = line({ type: "user", message: { role: "user", content: "<system-reminder>x</system-reminder>" } });
    await writeFile(file, queued + queued + reminder + prompt + call("t1"));
    const chunk = await readAgentChunk(file, null);
    expect(chunk.prompt).toBe("Check the ADR.");
  });

  it("skips a line longer than one read instead of stalling", async () => {
    const file = join(subagents, "agent-a3.jsonl");
    await writeFile(file, prompt);
    const first = await readAgentChunk(file, null);
    await appendFile(file, "{" + "w".repeat(LIMITS.agentMax + 5));
    const stuck = await readAgentChunk(file, first.cursor);
    expect(stuck.cursor.skipPartial).toBe(true);
    await appendFile(file, "}\n" + call("t3"));
    const after = await readAgentChunk(file, stuck.cursor);
    expect(after.steps).toEqual([{ kind: "tool", id: "t3", tool: "Read", text: "/x/t3" }]);
  });
});
