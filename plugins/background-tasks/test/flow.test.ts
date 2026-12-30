import { describe, expect, it } from "vitest";
import { joinPath, readFlow, withoutEndSlashes } from "../flow";
import { parseShell } from "../shell";
import type { Flow } from "../shared";

const read = (command: string, cwd: string | null = "/repo") => readFlow(command, { cwd, env: { BB_THREAD_STORAGE: "/bb/thr_1" } });
const pathOf = (flow: Flow, id: number) => flow.files[id]!.path ?? flow.files[id]!.label;
/** Each step as `[scripts] < [reads] > [writes] terminal`, with paths for ids. */
const shape = (flow: Flow) =>
  flow.steps.map((step) => ({
    text: step.stages.map((stage) => stage.text).join(" | "),
    runs: step.scripts.map((id) => pathOf(flow, id)),
    reads: step.reads.map((id) => pathOf(flow, id)),
    writes: step.writes.map(({ file, append, stream }) => `${append ? ">>" : ">"} ${pathOf(flow, file)} ${stream}`),
    terminal: step.terminal,
  }));

describe("readFlow", () => {
  it("shows a script whose whole output goes to a log", () => {
    expect(shape(read("bash ~/work/bench.sh > ~/work/bench.log 2>&1"))).toEqual([
      { text: "bash bench.sh", runs: ["$HOME/work/bench.sh"], reads: [], writes: ["> $HOME/work/bench.log both"], terminal: null },
    ]);
  });

  it("follows `cd` and variables, and reads a log back", () => {
    const flow = read('cd site && L=$BB_THREAD_STORAGE/logs; export D="$L"; timeout 300 uv run --with playwright python -I checks/suite.py one > $D/a.log 2>&1; echo "exit $?" >> $L/a.log; tail -5 $L/a.log | cut -c1-200');
    expect(shape(flow)).toEqual([
      { text: "python -I suite.py one", runs: ["/repo/site/checks/suite.py"], reads: [], writes: ["> /bb/thr_1/logs/a.log both"], terminal: null },
      { text: 'echo "exit $?"', runs: [], reads: [], writes: [">> /bb/thr_1/logs/a.log out"], terminal: null },
      { text: "tail -5 a.log | cut -c1-200", runs: [], reads: ["/bb/thr_1/logs/a.log"], writes: [], terminal: "out" },
    ]);
  });

  it("opens a bracketed run into steps that share its log", () => {
    const steps = shape(read("{ uptime; sh check.sh; } > all.log 2>&1"));
    expect(steps.map((step) => step.writes)).toEqual([["> /repo/all.log both"], ["> /repo/all.log both"]]);
    expect(shape(read("{ time sh check.sh > a.log 2>&1; } 2> a.time"))[0]!.writes).toEqual(["> /repo/a.log both", "> /repo/a.time err"]);
  });

  it("walks a loop over a written-out list value by value", () => {
    const flow = read("for t in A B; do python3 run.py $t > $t.log 2>&1; done");
    expect(flow.steps).toHaveLength(1);
    expect(flow.steps[0]!.kind).toBe("loop");
    expect(shape(flow)[0]!.writes).toEqual(["> /repo/A.log both", "> /repo/B.log both"]);
  });

  it("keeps a file name that only the run knows as it is written", () => {
    const flow = read("for i in $(seq 1 3); do sh x.sh > run-$i.log; done");
    expect(flow.files.find((file) => file.label === "run-$i.log")).toMatchObject({ path: null, sure: true });
  });

  it("takes code written inside the command as a file of its own", () => {
    const flow = read("python3 - <<'EOF' | tail -3\nprint('a > b')\nprint(2)\nEOF\necho done");
    expect(flow.files).toEqual([{ id: 0, label: "python3", path: null, sure: true, inline: { text: "print('a > b')\nprint(2)", language: "python" } }]);
    expect(flow.steps.map((step) => step.stages.map((stage) => stage.program))).toEqual([["python3", "tail"], ["echo"]]);
  });

  it("links a script the command writes first and then runs", () => {
    const flow = read("cat > /tmp/q.py <<'E'\nprint(1)\nE\npython3 -I /tmp/q.py");
    expect(shape(flow)).toMatchObject([{ writes: ["> /tmp/q.py out"] }, { runs: ["/tmp/q.py"], terminal: "out" }]);
  });

  it("takes the command out of a login shell that only wraps it", () => {
    expect(read("/bin/zsh -lc 'sh a.sh > a.log'").command).toBe("sh a.sh > a.log");
  });

  it("tells the order of `2>&1` and the file apart", () => {
    expect(shape(read("sh a.sh > a.log 2>&1"))[0]).toMatchObject({ writes: ["> /repo/a.log both"], terminal: null });
    expect(shape(read("sh a.sh 2>&1 > a.log"))[0]).toMatchObject({ writes: ["> /repo/a.log out"], terminal: "err" });
    expect(shape(read("sh a.sh > a.log"))[0]).toMatchObject({ writes: ["> /repo/a.log out"], terminal: "err" });
    expect(shape(read("sh a.sh &> /dev/null"))[0]).toMatchObject({ writes: [], terminal: null });
  });

  it("marks files it only guesses, and does not take patterns or URLs for files", () => {
    const flow = read("grep -E 'a.b|c/d' notes.txt; curl -s https://x.dev/a.json -o out.json; deploy spec.yaml");
    expect(flow.files.map(({ label, sure }) => [label, sure])).toEqual([["notes.txt", false], ["out.json", true], ["spec.yaml", false]]);
  });

  it("falls back to one step for text it cannot read", () => {
    const flow = read('echo "unclosed > a.log');
    expect(flow).toMatchObject({ parsed: false, files: [], steps: [{ start: 0, terminal: "out" }] });
  });

  it("keeps a folder change in the shell that made it", () => {
    const reads = (command: string) => readFlow(command, { cwd: "/w" }).files.map((file) => file.path);
    expect(reads("pushd sub; cat a.log; popd; cat b.log")).toEqual(["/w/sub/a.log", "/w/b.log"]);
    expect(reads("{ cd a; cat x.log; }; cat y.log")).toEqual(["/w/a/x.log", "/w/a/y.log"]);
    expect(reads("(cd a; cat x.log); cat y.log")).toEqual(["/w/a/x.log", "/w/y.log"]);
    expect(reads("cd a && cat x.log & cat y.log")).toEqual(["/w/a/x.log", "/w/y.log"]);
    expect(reads("cd a || exit 1; cat x.log")).toEqual(["/w/a/x.log"]);
  });

  it("does not guess the folder when only the run knows it", () => {
    for (const command of ["cd a || cd b; cat x.log", "if test -d a; then cd a; fi; cat x.log", 'cd "$(mktemp -d)"; cat x.log']) expect(readFlow(command, { cwd: "/w" }).files.map((file) => file.path), command).toEqual([null]);
  });

  it("marks every step of a chain sent to the background", () => {
    expect(read("mkdir -p x && sh a.sh & sleep 1").steps.map((step) => step.background)).toEqual([true, true, false]);
  });

  it("leaves the words for emptying a file to the interface", () => {
    expect(read(": > a.log; sh a.sh >> a.log").steps[0]!.stages).toEqual([{ program: ":", text: "" }]);
  });

  it("gives devices no node", () => {
    expect(read("python3 x.py < /dev/null > /dev/null 2>&1 | tee /dev/null").files.map((file) => file.label)).toEqual(["x.py"]);
  });

  it("shows a command that would take too long to take apart as one step", () => {
    const loops = (depth: number): string => (depth === 0 ? "cat x.txt > y.log" : `for v${depth} in 1 2 3 4 5 6 7 8 9 10 11 12; do ${loops(depth - 1)}; done`);
    const costly = [loops(8), `f() { ${"f; ".repeat(200)}}; f`, "echo " + '"$(echo '.repeat(3000) + "x" + ')"'.repeat(3000), "cd aaaaaaaa; ".repeat(15_000), "echo hi; ".repeat(100_000)];
    const from = performance.now();
    for (const command of costly) expect(read(command)).toMatchObject({ parsed: false, steps: [{ terminal: "out" }] });
    expect(performance.now() - from).toBeLessThan(2_000);
    expect(read(loops(2)).parsed).toBe(true);
    // A variable that doubles on every line stops being known instead of filling the memory.
    expect(read("a=xxxxxxxxxx; " + "a=$a$a; ".repeat(60) + "cat $a.txt").files).toEqual([]);
  });
});

describe("long runs of one character", () => {
  const quick = (run: () => void) => {
    const from = performance.now();
    run();
    return performance.now() - from;
  };

  it("takes 400,000 of them in under 200 ms", () => {
    const many = (char: string) => char.repeat(400_000);
    expect(quick(() => expect(withoutEndSlashes(`${many("/")}x`)).toHaveLength(400_001))).toBeLessThan(200);
    expect(withoutEndSlashes(`a${many("/")}`)).toBe("a");
    for (const char of [" ", "\t"]) {
      const command = `if true${many(char)}&& false; then echo; fi`;
      expect(quick(() => parseShell(command)), JSON.stringify(char)).toBeLessThan(200);
    }
    for (const char of ["/", " ", ";", "a"]) expect(quick(() => read(`cat ${many(char)}x`)), char).toBeLessThan(200);
  });

  it("reads the longest command it takes apart as quickly", () => {
    const slashes = "/".repeat(199_000);
    for (const command of [`cat ${slashes}x`, `echo 1 > ${slashes}x`, `${slashes}x 1`]) expect(quick(() => expect(read(command).parsed).toBe(true)), command.slice(0, 12)).toBeLessThan(200);
  });
});

describe("joinPath", () => {
  it("tidies a path and gives up on one with an unknown start", () => {
    expect(joinPath("/a/b", "../c/./d")).toBe("/a/c/d");
    expect(joinPath("$HOME/work", "../x")).toBe("$HOME/x");
    expect(joinPath("$HOME", "../x")).toBeNull();
    expect(joinPath(null, "x")).toBeNull();
  });
});
