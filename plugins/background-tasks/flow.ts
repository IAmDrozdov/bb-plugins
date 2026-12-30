// Reads a command into a flow: its steps, the files each step reads and writes, and where its output goes. Pure.
import { parseShell, ShellSyntaxError, type Group, type Node, type Pipeline, type Redirect, type Simple, type Word } from "./shell";
import type { Flow, FlowFile, FlowStep } from "./shared";

export const MAX_FILES = 24;
export const MAX_STEPS = 60;
const MAX_LOOP_VALUES = 12;
const MAX_INLINE_CHARS = 40_000;
/** `python3 -c '…'` this long gets a node of its own. */
const INLINE_CODE_MIN = 60;
/** Past these a command is shown as one plain step: nested loops multiply, and the server has one thread. */
const MAX_COMMAND_CHARS = 200_000;
const MAX_WORK = 60_000;
const MAX_VALUE_CHARS = 100_000;
const MAX_VARIABLE_CHARS = 4_096;

type Sink = { to: "terminal" } | { to: "none" } | { to: "file"; file: number; append: boolean };
const TERMINAL: Sink = { to: "terminal" };
const NONE: Sink = { to: "none" };

interface Context {
  cwd: string | null;
  /** Folders `popd` goes back to. */
  dirs: (string | null)[];
  vars: Map<string, string | null>;
  functions: Map<string, Node>;
  out: Sink;
  err: Sink;
  depth: number;
}

/** What one step touches, gathered over everything inside it. */
interface Touch {
  scripts: Set<number>;
  reads: Set<number>;
  writes: Map<number, { append: boolean; out: boolean; err: boolean }>;
  out: boolean;
  err: boolean;
}

interface Value {
  text: string;
  /** No part of it waits for the run. */
  known: boolean;
  glob: boolean;
  bare: boolean;
}

/** Programs that print nothing of their own: an inherited output file is not theirs. */
const SILENT = new Set(["sleep", "mkdir", "rm", "rmdir", "cp", "mv", "cd", "touch", "kill", "pkill", "wait", "true", "false", "test", "[", "[[", "export", "set", "unset", "exit", "return", "break", "continue", "read", "local", "trap", "chmod", "ln", "shift", "disown"]);
/** Their errors are not worth an arrow of their own. */
const NO_ERRORS = new Set(["echo", "printf", "cat", "date", "uptime", "seq"]);
/** Only change the shell itself: they steer the steps after them and are not steps. */
const SETUP = new Set(["cd", "export", "set", "unset", "local", "declare", "typeset", "readonly", "shopt", "setopt", "trap", "true", ":", "exit", "wait", "umask", "disown", "pushd", "popd"]);
/** Their operands are not files worth a node. */
const NO_FILES = new Set([...SILENT, ...SETUP, "echo", "printf", "ls", "pgrep", "git", "gh", "find", "fd", "which", "stat", "open", "basename", "dirname", "date", "uptime", "lsof", "ps", "seq", "du", "df", "realpath", "readlink", "command", "type", "brew", "bb"]);
/** The first operand is a pattern or a program, not a file. */
const PATTERN_FIRST = new Set(["grep", "egrep", "fgrep", "rg", "sed", "awk", "gawk", "jq", "yq", "perl"]);
const READERS = new Set(["cat", "tail", "head", "less", "wc", "source", ".", "bat"]);
const INTERPRETERS: Record<string, string> = { bash: "bash", sh: "bash", zsh: "bash", dash: "bash", python: "python", python3: "python", node: "javascript", bun: "javascript", deno: "javascript", tsx: "typescript", ruby: "ruby", perl: "perl", osascript: "applescript", psql: "sql", sqlite3: "sql" };
/** Interpreters whose first operand is a script. */
const RUNS_SCRIPT = new Set(["bash", "sh", "zsh", "dash", "python", "python3", "node", "bun", "deno", "tsx", "ruby", "perl", "osascript"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash"]);
const SCRIPT_EXTENSION = /\.(sh|bash|zsh|py|mjs|cjs|js|ts|tsx|rb|pl|command)$/;
const OUTPUT_FLAG = /^--?(output|out|outfile|out-file|output-file|log-file|logfile|junitxml|report|save)$/;
/** Flags that take a value, so the value is not the script. */
const UV_VALUE_FLAGS = new Set(["--with", "--with-requirements", "--with-editable", "--project", "--directory", "--python", "-p", "--extra", "--group", "--env-file", "--package", "--index", "--index-url", "-m"]);
const PYTHON_VALUE_FLAGS = new Set(["-W", "-X"]);
const NODE_VALUE_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--env-file"]);

/** `env` names variables set outside the command, such as `BB_THREAD_STORAGE`; `cwd` is where it started. */
export function readFlow(command: string, options: { cwd: string | null; env?: Record<string, string> }): Flow {
  const text = command.trim();
  if (text.length > MAX_COMMAND_CHARS) return plainFlow(text);
  try {
    return new Reader(text, options).read(parseShell(text)) ?? plainFlow(text);
  } catch (cause) {
    if (!(cause instanceof ShellSyntaxError)) throw cause;
    return plainFlow(text);
  }
}

/** A command this reader cannot take apart: one step that prints to the terminal. */
function plainFlow(command: string): Flow {
  const step: FlowStep = { start: 0, end: command.length, kind: "run", joiner: "then", background: false, stages: [{ program: programOf(command), text: oneLine(command) }], scripts: [], reads: [], writes: [], terminal: "out" };
  return { command, parsed: false, steps: [step], files: [] };
}

const programOf = (command: string) => baseOf(/^\S+/.exec(command)?.[0] ?? "");
const baseOf = (path: string) => path.slice(path.lastIndexOf("/") + 1) || path;

/** The look behind keeps it linear: a long run of slashes in the middle is tried once, not from each of them. */
export const withoutEndSlashes = (path: string) => path.replace(/(?<!\/)\/+$/, "");

const MAX_TEXT = 300;
export function oneLine(text: string): string {
  const line = text.replace(/\\\n/g, " ").replace(/\s+/g, " ").trim();
  return line.length > MAX_TEXT ? line.slice(0, MAX_TEXT - 1) + "…" : line;
}

/** Joins and tidies a path that may start with `$HOME` or `$TMPDIR`; null when its start is unknown. */
export function joinPath(cwd: string | null, path: string): string | null {
  const rooted = path.startsWith("/") || /^\$(HOME|TMPDIR)(\/|$)/.test(path);
  if (!rooted && cwd === null) return null;
  const full = rooted ? path : `${cwd}/${path}`;
  if (full.length > MAX_VARIABLE_CHARS) return null;
  const out: string[] = [];
  for (const part of full.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") out.push(part);
    else if (out.length === 0 || /^\$/.test(out[out.length - 1]!)) return null;
    else out.pop();
  }
  return full.startsWith("/") ? `/${out.join("/")}` : out.join("/");
}

class Reader {
  private readonly steps: FlowStep[] = [];
  private readonly files: FlowFile[] = [];
  private readonly byKey = new Map<string, number>();
  private work = 0;

  constructor(
    private readonly source: string,
    private readonly options: { cwd: string | null; env?: Record<string, string> },
  ) {}

  read(list: Pipeline[]): Flow | null {
    const wrapped = this.unwrap(list);
    if (wrapped !== null) return readFlow(wrapped, this.options);
    const vars = new Map<string, string | null>([["HOME", "$HOME"], ["TMPDIR", "$TMPDIR"], ...Object.entries(this.options.env ?? {})]);
    this.walk(list, { cwd: this.options.cwd, dirs: [], vars, functions: new Map(), out: TERMINAL, err: TERMINAL, depth: 0 });
    if (this.steps.length === 0) return null;
    return { command: this.source, parsed: true, steps: this.steps, files: this.files };
  }

  /** The command inside a lone `/bin/zsh -lc '…'`, the way Codex starts its own. */
  private unwrap(list: Pipeline[]): string | null {
    const [only] = list;
    if (list.length !== 1 || only!.stages.length !== 1) return null;
    const node = only!.stages[0]!;
    if (node.type !== "simple" || node.redirects.length > 0 || node.assigns.length > 0 || node.words.length !== 3) return null;
    const [program, flag, inner] = node.words.map((word) => (word.parts.length === 1 && word.parts[0]!.kind === "text" ? word.parts[0]!.text : null));
    return typeof program === "string" && SHELLS.has(baseOf(program)) && typeof flag === "string" && /^-l?c$/.test(flag) && typeof inner === "string" && inner.trim() !== "" ? inner : null;
  }

  private spend(chars: number) {
    this.work += 1 + chars / 200;
    if (this.work > MAX_WORK) throw new ShellSyntaxError("too much to take apart");
  }

  // Steps

  /** Runs each pipeline in the shell it has: a chain sent to the background gets its own. */
  private inOrder(list: readonly Pipeline[], context: Context, run: (pipeline: Pipeline, shell: Context) => void) {
    let shell = context;
    for (const pipeline of list) {
      if (pipeline.joiner === "then") shell = pipeline.background ? { ...this.copy(context), depth: context.depth } : context;
      const from = shell.cwd;
      run(pipeline, shell);
      // `cd a || cd b`: only the run knows which one it was.
      if (pipeline.joiner === "or" && shell.cwd !== from) shell.cwd = null;
    }
  }

  private walk(list: Pipeline[], around: Context) {
    this.inOrder(list, around, (pipeline, context) => {
      if (this.steps.length >= MAX_STEPS) return;
      const [first] = pipeline.stages;
      if (pipeline.stages.length === 1 && first!.type === "function") {
        context.functions.set(first!.name, first!.body);
        return;
      }
      if (pipeline.stages.length === 1 && first!.type === "group" && context.depth < 8) {
        // A bracketed run opens into its own steps, which inherit where its output goes.
        const before = this.steps.length;
        const inner = this.redirected(this.enter(first!, context), first!.redirects, newTouch());
        this.walk(first!.body, inner);
        if (!first!.own) context.cwd = inner.cwd;
        this.claimSinks(inner, context, before);
        for (let index = before; index < this.steps.length; index++) {
          if (index === before) this.steps[index]!.joiner = pipeline.joiner;
          this.steps[index]!.background ||= pipeline.background;
        }
        return;
      }
      if (first!.type === "simple" && pipeline.stages.length === 1 && this.isSetup(first!, context)) {
        this.touchSimple(first!, context, newTouch(), true);
        return;
      }
      const touch = newTouch();
      this.touchPipeline(pipeline, context, touch);
      this.steps.push({
        start: pipeline.start,
        end: pipeline.end,
        kind: first!.type === "block" && pipeline.stages.length === 1 ? first!.kind : "run",
        joiner: pipeline.joiner,
        background: pipeline.background,
        stages: pipeline.stages.map((node) => this.stageOf(node, context)),
        scripts: [...touch.scripts],
        reads: [...touch.reads].filter((file) => !touch.scripts.has(file)),
        writes: [...touch.writes].map(([file, { append, out, err }]) => ({ file, append, stream: out && err ? "both" : err ? "err" : "out" })),
        terminal: touch.out ? "out" : touch.err ? "err" : null,
      });
    });
  }

  /** A bracket's output file nothing inside wrote to (`{ time x > a; } 2> b`) belongs to its last step. */
  private claimSinks(inner: Context, outer: Context, from: number) {
    const last = this.steps[this.steps.length - 1];
    if (last === undefined || this.steps.length === from) return;
    for (const stream of ["out", "err"] as const) {
      const sink = inner[stream];
      if (sink.to !== "file" || sink === outer[stream]) continue;
      if (this.steps.slice(from).some((step) => step.writes.some((write) => write.file === sink.file))) continue;
      last.writes.push({ file: sink.file, append: sink.append, stream });
    }
  }

  private isSetup(node: Simple, context: Context): boolean {
    if (node.redirects.length > 0) return false;
    if (node.words.length === 0) return !node.assigns.some((assign) => assign.value.parts.some((part) => part.kind === "opaque" && part.inner !== null));
    const program = this.valueOf(node.words[0]!, context);
    return program.known && SETUP.has(program.text);
  }

  /** A shell of its own: what changes there stays there. */
  private copy(context: Context): Context {
    return { ...context, dirs: [...context.dirs], vars: new Map(context.vars), functions: new Map(context.functions), depth: context.depth + 1 };
  }

  private enter(group: Group, context: Context): Context {
    return group.own ? this.copy(context) : { ...context, depth: context.depth + 1 };
  }

  /** How a stage reads on its step: the program, and its words with long paths cut to their names. */
  private stageOf(node: Node, context: Context): { program: string; text: string } {
    if (node.type === "block") return { program: node.kind, text: oneLine(node.head) };
    if (node.type !== "simple") return { program: "", text: oneLine(this.source.slice(node.start, node.end)) };
    if (node.words.length === 0) return { program: "", text: oneLine(node.assigns.map((assign) => `${assign.name}=${this.source.slice(assign.value.start, assign.value.end)}`).join(" ") || this.source.slice(node.start, node.end)) };
    const { rest } = this.strip(node.words, this.copy(context));
    const words = rest.length === 0 ? node.words : rest;
    const program = this.valueOf(words[0]!, context);
    if (program.text === ":" && node.redirects.length > 0) return { program: ":", text: "" };
    const text = words
      .map((word, index) => {
        const value = this.valueOf(word, context);
        const raw = this.source.slice(word.start, word.end);
        if (index === 0) return baseOf(value.known ? value.text : raw);
        if (!value.known || value.glob || /\s/.test(value.text) || !/^[\w@.~$+-]*\/[\w@.~$+/-]*$/.test(value.text)) return raw;
        return value.text.startsWith("/dev/") ? raw : baseOf(withoutEndSlashes(value.text)) || raw;
      })
      .join(" ");
    const heredoc = node.redirects.find((redirect) => redirect.heredoc !== null)?.heredoc;
    const name = baseOf(program.known ? program.text : this.source.slice(words[0]!.start, words[0]!.end));
    return { program: name, text: oneLine(name === "cat" && heredoc != null ? `${text} <<${heredoc.delimiter}` : text) };
  }

  // Words

  private valueOf(word: Word, context: Context): Value {
    let text = "";
    let known = true;
    let glob = false;
    let bare = true;
    word.parts.forEach((part, index) => {
      if (text.length > MAX_VALUE_CHARS) {
        known = false;
        return;
      }
      if (part.kind === "text") {
        let piece = part.text;
        if (!part.quoted) {
          if (index === 0 && /^~(\/|$)/.test(piece)) piece = `$HOME${piece.slice(1)}`;
          if (/[*?[]|\{[^{},]*,[^{}]*\}/.test(piece)) glob = true;
        } else bare = false;
        text += piece;
        return;
      }
      if (part.kind === "var") {
        const value = part.name === "PWD" ? context.cwd : (context.vars.get(part.name) ?? part.fallback);
        if (value === null || value === undefined) {
          known = false;
          text += `$${part.name}`;
        } else text += value;
        return;
      }
      known = false;
      text += part.raw;
    });
    this.spend(text.length);
    return { text, known, glob, bare };
  }

  private fileAt(value: Value, context: Context, sure: boolean): number | null {
    const path = value.known && !value.glob ? joinPath(context.cwd, value.text) : null;
    if ((!value.known && !sure) || value.text.startsWith("/dev/")) return null;
    const key = path ?? `?${context.cwd ?? ""}?${value.text}`;
    const known = this.byKey.get(key);
    if (known !== undefined) {
      if (sure) this.files[known]!.sure = true;
      return known;
    }
    if (this.files.length >= MAX_FILES) return null;
    return this.addFile(key, { label: baseOf(withoutEndSlashes(value.text)), path, sure, inline: null });
  }

  private addFile(key: string, file: Omit<FlowFile, "id">): number {
    const id = this.files.length;
    this.files.push({ id, ...file });
    this.byKey.set(key, id);
    return id;
  }

  private inlineFile(text: string, language: string, program: string): number | null {
    if (this.files.length >= MAX_FILES) return null;
    return this.addFile(`<inline ${this.files.length}`, { label: program, path: null, sure: true, inline: { text: text.slice(0, MAX_INLINE_CHARS), language } });
  }

  // What a node touches

  private touchPipeline(pipeline: Pipeline, context: Context, touch: Touch) {
    pipeline.stages.forEach((node, index) => {
      const last = index === pipeline.stages.length - 1;
      // Every stage but a lone one runs in a shell of its own.
      const own = pipeline.stages.length === 1 ? context : this.copy(context);
      this.touchNode(node, last ? own : { ...own, out: NONE }, touch);
    });
  }

  private touchList(list: Pipeline[], context: Context, touch: Touch) {
    this.inOrder(list, context, (pipeline, shell) => this.touchPipeline(pipeline, shell, touch));
  }

  private touchNode(node: Node, context: Context, touch: Touch) {
    if (context.depth > 8) return;
    this.spend(0);
    switch (node.type) {
      case "function":
        context.functions.set(node.name, node.body);
        return;
      case "group": {
        const inner = this.redirected(this.enter(node, context), node.redirects, touch);
        this.touchList(node.body, inner, touch);
        if (!node.own) context.cwd = inner.cwd;
        return;
      }
      case "block": {
        const inner = { ...this.redirected(context, node.redirects, touch), depth: context.depth + 1 };
        const values = node.variable?.values.map((word) => this.valueOf(word, context)) ?? [];
        const listed = values.length > 0 && values.every((value) => value.known && !value.glob);
        // A loop over a written-out list is walked value by value, so its files get their real names.
        for (const value of listed ? values.slice(0, MAX_LOOP_VALUES).map((each) => each.text) : [null]) {
          if (node.variable !== null) inner.vars.set(node.variable.name, value);
          this.touchList(node.body, inner, touch);
        }
        // A `cd` inside may have run or not.
        if (inner.cwd !== context.cwd) context.cwd = null;
        return;
      }
      case "simple":
        this.touchSimple(node, context, touch);
    }
  }

  /** The context after these redirects; each file they open is written even if nothing is printed. */
  private redirected(context: Context, redirects: readonly Redirect[], touch: Touch, direct = false): Context {
    const next = { ...context };
    for (const { op, fd, target } of redirects) {
      if (op === "<" || op === "<<" || op === "<<-" || op === "<<<") {
        if (op === "<") {
          const file = this.fileAt(this.valueOf(target, context), context, true);
          if (file !== null) touch.reads.add(file);
        }
        continue;
      }
      const value = this.valueOf(target, context);
      if (op === ">&" || op === "<&") {
        if (value.text === "1") next.err = fd === 2 ? next.out : next.err;
        else if (value.text === "2" && (fd === null || fd === 1)) next.out = next.err;
        else if (value.text === "-") {
          if (fd === 2) next.err = NONE;
          else next.out = NONE;
        } else if (!/^\d+$/.test(value.text)) next.out = next.err = this.sinkOf(value, context, false, touch, direct);
        continue;
      }
      const sink = this.sinkOf(value, context, op === ">>" || op === "&>>", touch, direct);
      if (op.startsWith("&")) next.out = next.err = sink;
      else if (fd === 2) next.err = sink;
      else if (fd === null || fd === 1) next.out = sink;
    }
    return next;
  }

  private sinkOf(value: Value, context: Context, append: boolean, touch: Touch, direct: boolean): Sink {
    if (value.text === "/dev/null") return NONE;
    if (/^\/dev\/(stdout|stderr|tty|fd\/\d)$/.test(value.text)) return TERMINAL;
    const file = this.fileAt(value, context, true);
    if (file === null) return NONE;
    if (direct) this.write(touch, { to: "file", file, append }, "none");
    return { to: "file", file, append };
  }

  private write(touch: Touch, sink: Sink, stream: "out" | "err" | "none") {
    if (sink.to === "none") return;
    if (sink.to === "terminal") {
      if (stream !== "none") touch[stream] = true;
      return;
    }
    const now = touch.writes.get(sink.file);
    touch.writes.set(sink.file, {
      append: (now?.append ?? true) && sink.append,
      out: (now?.out ?? false) || stream === "out",
      err: (now?.err ?? false) || stream === "err",
    });
  }

  private touchSimple(node: Simple, context: Context, touch: Touch, setup = false) {
    this.spend(node.end - node.start);
    const own = this.redirected(context, node.redirects, touch, true);
    for (const word of [...node.assigns.map((assign) => assign.value), ...node.words, ...node.redirects.map((redirect) => redirect.target)]) this.touchInner(word, context, touch);
    const assigned = node.assigns.map((assign) => {
      const value = this.valueOf(assign.value, context);
      return [assign.name, value.known && !value.glob && value.text.length <= MAX_VARIABLE_CHARS ? value.text : null] as const;
    });
    if (node.words.length === 0) {
      for (const [name, value] of assigned) context.vars.set(name, value);
      return;
    }
    const { rest, context: inside } = this.strip(node.words, this.copy({ ...own, vars: own.vars }));
    if (rest.length === 0) return;
    const program = this.valueOf(rest[0]!, context);
    const name = baseOf(program.text);
    if (program.known && SETUP.has(name)) this.applySetup(name, rest.slice(1), context);
    const called = program.known ? context.functions.get(program.text) : undefined;
    if (called !== undefined) {
      const run = this.copy(own);
      for (const [key, value] of assigned) run.vars.set(key, value);
      this.touchNode(called, run, touch);
      context.cwd = run.cwd;
      return;
    }
    if (setup) return;
    this.touchOperands(name, program, rest, node, inside, own, touch);
    if (SILENT.has(name) || editsInPlace(name, rest.map((word) => this.valueOf(word, context).text))) return;
    this.write(touch, own.out, "out");
    if (!NO_ERRORS.has(name) || sameSink(own.out, own.err)) this.write(touch, own.err, "err");
  }

  /** Commands inside `$(…)`: what they read and write counts, what they print is taken by the word. */
  private touchInner(word: Word, context: Context, touch: Touch) {
    for (const part of word.parts) {
      if (part.kind !== "opaque" || part.inner === null || context.depth > 4) continue;
      this.touchNested(part.inner, { ...context, out: NONE }, touch);
    }
  }

  private touchNested(source: string, context: Context, touch: Touch) {
    this.spend(source.length * 10);
    let list: Pipeline[];
    try {
      list = parseShell(source);
    } catch (cause) {
      if (cause instanceof ShellSyntaxError) return;
      throw cause;
    }
    this.touchList(list, this.copy(context), touch);
  }

  private applySetup(name: string, args: readonly Word[], context: Context) {
    if (name === "popd") {
      context.cwd = args.length > 0 ? null : (context.dirs.pop() ?? null);
      return;
    }
    if (name === "cd" || name === "pushd") {
      if (name === "pushd") context.dirs.push(context.cwd);
      const target = args.map((word) => this.valueOf(word, context)).find((value) => !value.text.startsWith("-") || value.text === "-");
      context.cwd = target === undefined ? (name === "cd" ? "$HOME" : null) : !target.known || target.glob || target.text === "-" ? null : joinPath(context.cwd, target.text);
      return;
    }
    if (!["export", "local", "declare", "typeset", "readonly"].includes(name)) return;
    for (const word of args) {
      const value = this.valueOf(word, context);
      const equals = value.text.indexOf("=");
      if (equals > 0) context.vars.set(value.text.slice(0, equals), value.known && value.text.length <= MAX_VARIABLE_CHARS ? value.text.slice(equals + 1).replace(/^~(?=\/|$)/, "$HOME") : null);
    }
  }

  /** Drops what only wraps a command, such as `timeout 300`, `env A=b` and `uv run`. */
  private strip(words: readonly Word[], context: Context): { rest: readonly Word[]; context: Context } {
    let rest = words;
    const text = (index: number) => (rest[index] === undefined ? "" : this.valueOf(rest[index]!, context).text);
    const dropFlags = (values: ReadonlySet<string>) => {
      while (text(0).startsWith("-")) {
        const flag = text(0);
        if (flag === "--directory" && rest[1] !== undefined) {
          const value = this.valueOf(rest[1]!, context);
          context.cwd = value.known ? joinPath(context.cwd, value.text) : null;
        }
        if (flag === "-m") return;
        rest = rest.slice(values.has(flag) ? 2 : 1);
      }
    };
    for (let guard = 0; guard < 6 && rest.length > 1; guard++) {
      const name = baseOf(text(0));
      if (name === "timeout" || name === "gtimeout") {
        rest = rest.slice(1);
        dropFlags(new Set(["-k", "-s", "--signal", "--kill-after"]));
        rest = rest.slice(1);
      } else if (name === "env") {
        rest = rest.slice(1);
        dropFlags(new Set(["-u", "-C", "-S"]));
        while (/^[A-Za-z_]\w*=/.test(text(0))) rest = rest.slice(1);
      } else if (name === "nice") {
        rest = rest.slice(1);
        dropFlags(new Set(["-n"]));
      } else if (name === "caffeinate") {
        rest = rest.slice(1);
        dropFlags(new Set(["-t", "-w"]));
      } else if (name === "xargs") {
        rest = rest.slice(1);
        dropFlags(new Set(["-n", "-P", "-I", "-L", "-d"]));
      } else if (["nohup", "time", "exec", "command", "builtin", "sudo", "stdbuf", "setsid"].includes(name)) {
        rest = rest.slice(1);
        dropFlags(new Set());
      } else if (name === "uv" && text(1) === "run") {
        rest = rest.slice(2);
        dropFlags(UV_VALUE_FLAGS);
      } else break;
    }
    return { rest, context };
  }

  /** The files named by a command's operands. `inside` is where it runs, `own` where its output goes. */
  private touchOperands(name: string, program: Value, words: readonly Word[], node: Simple, inside: Context, own: Context, touch: Touch) {
    const heredoc = node.redirects.find((redirect) => redirect.heredoc !== null)?.heredoc ?? null;
    let operands = words.slice(1);
    const script = (file: number | null) => file !== null && touch.scripts.add(file);

    if (program.known && program.text.includes("/") && !RUNS_SCRIPT.has(name) && !/\/bin\//.test(program.text)) script(this.fileAt(program, inside, SCRIPT_EXTENSION.test(name)));
    // `uv run x.py` and an executable script named without a folder.
    else if (program.known && SCRIPT_EXTENSION.test(name)) script(this.fileAt(program, inside, true));

    if (RUNS_SCRIPT.has(name)) {
      const valued = name.startsWith("python") ? PYTHON_VALUE_FLAGS : name === "node" ? NODE_VALUE_FLAGS : new Set<string>();
      while (operands.length > 0) {
        const value = this.valueOf(operands[0]!, inside);
        if (!value.text.startsWith("-") || value.text === "-") break;
        const runsModule = value.text === "-m" && name.startsWith("python");
        const runsCode = SHELLS.has(name) ? /^-\w*c$/.test(value.text) : name.startsWith("python") ? value.text === "-c" : /^(-e|--eval|-p|-pe|--print)$/.test(value.text);
        if (runsModule) return this.touchArguments("", operands.slice(2), inside, touch);
        if (runsCode && operands[1] !== undefined) {
          const code = this.valueOf(operands[1], inside);
          if (SHELLS.has(name)) this.touchNested(code.text, { ...inside, out: own.out, err: own.err }, touch);
          else if (code.text.includes("\n") || code.text.length >= INLINE_CODE_MIN) script(this.inlineFile(code.text, INTERPRETERS[name]!, name));
          return this.touchArguments("", operands.slice(2), inside, touch);
        }
        operands = operands.slice(valued.has(value.text) ? 2 : 1);
      }
      if ((name === "bun" || name === "deno") && operands[0] !== undefined && this.valueOf(operands[0], inside).text === "run") operands = operands.slice(1);
      const first = operands[0] === undefined ? null : this.valueOf(operands[0], inside);
      if (heredoc !== null && (first === null || first.text === "-")) {
        script(this.inlineFile(heredoc.text, INTERPRETERS[name]!, name));
        return this.touchArguments("", operands.slice(1), inside, touch);
      }
      if (first !== null && first.text !== "-") {
        script(this.fileAt(first, inside, true));
        return this.touchArguments("", operands.slice(1), inside, touch);
      }
      return;
    }
    if (heredoc !== null && name !== "cat" && name !== "tee") script(this.inlineFile(heredoc.text, languageOf(heredoc.delimiter, words.map((word) => this.source.slice(word.start, word.end)).join(" ")), name));
    this.touchArguments(name, operands, inside, touch);
  }

  private touchArguments(name: string, words: readonly Word[], context: Context, touch: Touch) {
    if (NO_FILES.has(name)) {
      if (name === "cp" || name === "mv") this.touchCopy(name, words, context, touch);
      return;
    }
    const inPlace = editsInPlace(name, words.map((word) => this.valueOf(word, context).text));
    const written = (file: number | null, append = false) => file !== null && this.write(touch, { to: "file", file, append }, "out");
    let skipFirst = PATTERN_FIRST.has(name) && !words.some((word) => /^-[ef]$/.test(this.valueOf(word, context).text));
    let flag = "";
    for (const word of words) {
      const value = this.valueOf(word, context);
      const before = flag;
      flag = value.text.startsWith("-") ? value.text : "";
      if (flag !== "") {
        const [key, rest] = [flag.split("=", 1)[0]!, flag.includes("=") ? flag.slice(flag.indexOf("=") + 1) : ""];
        if (rest !== "" && looksLikeFile(rest)) {
          const file = this.fileAt({ ...value, text: rest.replace(/^~(?=\/)/, "$HOME") }, context, OUTPUT_FLAG.test(key));
          if (OUTPUT_FLAG.test(key)) written(file);
          else if (file !== null) touch.reads.add(file);
        }
        continue;
      }
      if (OUTPUT_FLAG.test(before) || (before === "-o" && /^(curl|wget|cc|gcc|clang|go|ffmpeg|pandoc)$/.test(name))) {
        if (looksLikeFile(value.text) && value.text !== "/dev/null") written(this.fileAt(value, context, true));
        continue;
      }
      if (inPlace && before === "-i" && value.text === "") continue;
      if (skipFirst) {
        skipFirst = false;
        continue;
      }
      if (name === "tee") {
        written(this.fileAt(value, context, true), words.some((each) => this.valueOf(each, context).text === "-a"));
        continue;
      }
      if (!value.known || value.glob) continue;
      const reader = READERS.has(name);
      if (!reader && !looksLikeFile(value.text)) continue;
      // `tail -n 5 x`: the number is the flag's.
      if (reader && /^\d+$/.test(value.text)) continue;
      const file = this.fileAt(value, context, reader);
      if (file === null) continue;
      if (inPlace) written(file, true);
      else touch.reads.add(file);
    }
  }

  private touchCopy(name: string, words: readonly Word[], context: Context, touch: Touch) {
    const paths = words.map((word) => this.valueOf(word, context)).filter((value) => !value.text.startsWith("-"));
    const target = paths.pop();
    if (target === undefined || paths.length !== 1) return;
    // The target may be a folder; only a file there gets a node.
    const to = looksLikeFile(target.text) ? this.fileAt(target, context, false) : null;
    if (to !== null) this.write(touch, { to: "file", file: to, append: false }, "out");
    if (name === "cp" && paths[0]!.known && !paths[0]!.glob && looksLikeFile(paths[0]!.text)) {
      const from = this.fileAt(paths[0]!, context, false);
      if (from !== null) touch.reads.add(from);
    }
  }
}

const editsInPlace = (name: string, words: readonly string[]) => name === "sed" && words.some((word) => /^-i/.test(word));
const sameSink = (one: Sink, other: Sink) => one.to === other.to && (one.to !== "file" || one.file === (other as { file: number }).file);
const newTouch = (): Touch => ({ scripts: new Set(), reads: new Set(), writes: new Map(), out: false, err: false });

/** A word that could name a file: no spaces, not a URL, with a folder or an extension. */
function looksLikeFile(text: string): boolean {
  if (text === "" || text.length > 400 || /[\s:,;()'"`|<>{}=\\]/.test(text) || /\/$/.test(text)) return false;
  return /\.[A-Za-z]\w{0,9}$/.test(text) || (text.includes("/") && !/^\/[^/]*$/.test(text));
}

function languageOf(delimiter: string, command: string): string {
  if (/py/i.test(delimiter) || /\bpython/.test(command)) return "python";
  if (/sql/i.test(delimiter) || /\b(psql|sqlite3|mysql)\b/.test(command)) return "sql";
  if (/^(js|node)/i.test(delimiter) || /\bnode\b/.test(command)) return "javascript";
  if (/^(sh|bash)/i.test(delimiter)) return "bash";
  return "text";
}
