import { describe, expect, it } from "vitest";
import { readFlow } from "../flow";
import { boardOf, emptyOutput, outputNote, pickOutput, pickSource, sourceNote, wantMode } from "../flow-model";
import type { FileFact } from "../shared";

const read = (command: string) => readFlow(command, { cwd: "/repo" });
const START = 1_000_000;
const fact = (over: Partial<FileFact> = {}): FileFact => ({ status: "text", path: "/repo/x", shown: "/repo/x", size: 10, modifiedAt: START + 5_000, ageMs: 60_000, ...over });
const running = { state: "running", startedAt: START, endedAt: null } as const;
const ended = { state: "completed", startedAt: START, endedAt: START + 60_000 } as const;
const labels = (placed: { file: { label: string }; row: number }[]) => placed.map(({ file, row }) => `${file.label}@${row}`);

describe("boardOf", () => {
  it("puts the script on the left, its log on the right, and drops the output nothing reaches", () => {
    const flow = read("bash a.sh > a.log 2>&1");
    const board = boardOf(flow, [], false);
    expect([labels(board.sources), labels(board.outputs), board.terminal]).toEqual([["a.sh@0"], ["a.log@0"], null]);
    expect(board.edges).toEqual([{ from: "file:1", to: "step:0", kind: "run", sole: false }, { from: "step:0", to: "file:0", kind: "write", sole: true }]);
    expect(boardOf(flow, [], true).terminal).toBe(0);
  });

  it("stands a log beside the step that fills it, and the task's output beside the last step that prints", () => {
    const board = boardOf(read("uptime; sh a.sh > a.log 2>&1; echo $? >> a.log; tail -3 a.log; uptime"), [], false);
    expect([labels(board.sources), labels(board.outputs), board.terminal]).toEqual([["a.sh@1"], ["a.log@1"], 3]);
    expect(board.steps.map(({ quiet }) => quiet)).toEqual([true, false, true, false, true]);
    expect(board.edges).toContainEqual({ from: "file:0", to: "step:3", kind: "read", sole: false });
    // The note `echo` adds is not what makes the log grow; with two real writers nobody can tell.
    expect(board.edges.filter((edge) => edge.sole)).toEqual([expect.objectContaining({ from: "step:1", to: "file:0" }), expect.objectContaining({ from: "step:3", to: "terminal" })]);
    expect(boardOf(read("sh a.sh > x.log; sh b.sh >> x.log"), [], false).edges.some((edge) => edge.sole)).toBe(false);
  });

  it("shows a guessed file only once it is known to exist", () => {
    const flow = read("deploy spec.yaml");
    expect(labels(boardOf(flow, [], false).sources)).toEqual([]);
    expect(labels(boardOf(flow, [fact()], false).sources)).toEqual(["spec.yaml@0"]);
    expect(labels(boardOf(flow, [fact({ status: "other" })], false).sources)).toEqual([]);
  });
});

describe("what opens by itself", () => {
  const flow = read("sh build.sh; sh check.sh > check.log 2>&1; tail -3 check.log");
  const id = (label: string) => flow.files.find((file) => file.label === label)!.id;
  const facts = (log: FileFact | null) => flow.files.map((file) => (file.label === "check.log" ? log : fact()));

  it("opens the log the task fills, with the script behind it", () => {
    const known = facts(fact());
    const board = boardOf(flow, known, true);
    const output = pickOutput(flow, board, known, START, true);
    expect(output).toEqual({ kind: "file", file: id("check.log") });
    expect(pickSource(flow, board, known, output)).toEqual({ kind: "file", file: id("check.sh") });
  });

  it("opens the task's own output while the log is missing or left from an earlier run", () => {
    for (const log of [fact({ status: "missing", size: 0, modifiedAt: null }), fact({ modifiedAt: START - 60_000 })]) {
      const known = facts(log);
      expect(pickOutput(flow, boardOf(flow, known, true), known, START, true)).toEqual({ kind: "terminal" });
    }
  });

  it("opens the command when there is no script to show", () => {
    const plain = read("gh pr checks 5 --watch");
    const board = boardOf(plain, [], true);
    expect(pickSource(plain, board, [], { kind: "terminal" })).toEqual({ kind: "command", step: null });
  });

  it("reads scripts and source files from the start, logs from the end", () => {
    const mixed = read("python3 run > out.json; cat notes.md");
    expect(mixed.files.map((file) => [file.label, wantMode(mixed, file.id)])).toEqual([["out.json", "whole"], ["run", "whole"], ["notes.md", "whole"]]);
    expect(wantMode(flow, id("check.log"))).toBe("tail");
    const inputs = read("cat notes.txt | python3 run.py; tail -f app.log");
    expect(inputs.files.map((file) => [file.label, wantMode(inputs, file.id)])).toEqual([["notes.txt", "whole"], ["run.py", "whole"], ["app.log", "tail"]]);
  });
});

describe("notes", () => {
  const flow = read("sh a.sh > a.log");
  const [log, script] = flow.files;
  it("says how an output is doing", () => {
    expect(outputNote(log!, fact({ ageMs: 2_000 }), running, 0)).toEqual({ tone: "live", text: "10 Б · пишется" });
    expect(outputNote(log!, fact({ ageMs: 2_000 }), running, 30_000)).toEqual({ tone: "plain", text: "10 Б · 32 с назад" });
    expect(outputNote(log!, fact({ status: "missing" }), running, 0).text).toBe("ещё не создан");
    expect(outputNote(log!, fact({ status: "missing" }), ended, 0).text).toBe("файла нет");
    expect(outputNote(log!, fact({ modifiedAt: START - 10_000 }), running, 0).text).toBe("10 Б · старше запуска");
    expect(outputNote(log!, fact(), ended, 0)).toEqual({ tone: "plain", text: "10 Б" });
    expect(outputNote(log!, fact({ modifiedAt: START + 90_000 }), ended, 0).tone).toBe("warn");
  });

  it("warns when a script is not the one that ran", () => {
    expect(sourceNote(flow, script!, fact({ modifiedAt: START - 1 }), running)).toEqual({ tone: "plain", text: "10 Б" });
    expect(sourceNote(flow, script!, fact(), running)).toEqual({ tone: "warn", text: "10 Б · изменён после запуска" });
    // The command wrote this one itself.
    const own = read("sleep 5; cat > b.py <<'E'\nprint(1)\nE\npython3 b.py");
    expect(sourceNote(own, own.files[0]!, fact(), running).tone).toBe("plain");
  });

  it("calls the output deleted only on the machine's word", () => {
    expect(emptyOutput("missing", false)).toContain("уже удалён");
    expect(emptyOutput("unread", false)).toBe("Вывод пока не прочитан.");
    expect(emptyOutput("missing", true)).toBe("Файл вывода ещё не создан.");
  });
});
