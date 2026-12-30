import type { Check, CheckLabel, Evidence, Notice, Request as Asked } from "./schema";
import { excerpt, type Event, type Form, type Threads } from "./progress";
import { formTitles } from "./questions";
import { parse, program, readOnly, reads, setup } from "./shell";
import { isTask, turnSender, type Request, type RequestReader } from "./requests";

type Item = Extract<Event, { type: "item/completed" }>["data"]["item"];
type Command = Extract<Item, { type: "commandExecution" }>;
type Kind = "test" | "types" | "lint" | "build" | "script";
type Known = { name: string; label?: CheckLabel; kind: Kind; part: boolean };
export type Result = Pick<Check, "name" | "label" | "result" | "basis" | "code" | "passed" | "failed" | "part" | "piped"> & {
  /** Commands after the check in the same line that may change files. */
  rest: boolean;
};

const flag = (args: string[], ...names: string[]) =>
  args.some((a) => names.some((n) => a === n || a.startsWith(n + "=")));
const plain = (args: string[]) => args.filter((a) => !a.startsWith("-"));

/** A program that checks the work, or null for anything else, including runs that test nothing. */
function recognize(input: string[]): Known | null {
  let w = program(input);
  for (let guard = 0; guard < 4; guard++) {
    const [a, b] = w;
    if (a === "npx" || a === "bunx") w = w.slice(1).filter((x, i) => i > 0 || !/^-(?:y|-yes)$/.test(x));
    else if ((a === "pnpm" || a === "yarn") && (b === "exec" || b === "dlx")) w = w.slice(2);
    else if ((a === "uv" || a === "poetry" || a === "pipenv" || a === "hatch") && b === "run") w = w.slice(2);
    else if (/^python3?$/.test(a ?? "") && b === "-m") w = w.slice(2);
    else if (a === "bundle" && b === "exec") w = w.slice(2);
    else if (/^(?:ba|z)?sh$|^node$|^python3?$/.test(a ?? "") && /[/.]/.test(b ?? "") && !b.startsWith("-")) w = w.slice(1);
    else break;
  }
  const [name = "", ...args] = w;
  const base = name.split("/").pop() ?? "";
  const help = flag(args, "--help", "-h", "--version");
  if (help) return null;
  if (name === "pytest" || name === "py.test") {
    if (flag(args, "--co", "--collect-only", "--fixtures", "--markers", "--setup-plan")) return null;
    const part = flag(args, "-k", "-m", "--lf", "--last-failed", "--deselect") || args.some((a) => /::|\.py$|\//.test(a));
    return { name: "pytest", kind: "test", part };
  }
  if (name === "vitest") {
    const sub = args[0] && !args[0].startsWith("-") ? args[0] : "";
    if (sub === "list" || sub === "watch" || sub === "dev" || sub === "bench" || flag(args, "--watch", "--list")) return null;
    const rest = sub === "run" || sub === "related" ? args.slice(1) : args;
    const part = sub === "related" || flag(rest, "-t", "--testNamePattern", "--changed") || plain(rest).length > 0;
    return { name: "Vitest", kind: "test", part };
  }
  if (name === "jest") {
    if (flag(args, "--listTests", "--showConfig", "--watch", "--watchAll")) return null;
    const part =
      flag(args, "-t", "--testNamePattern", "--testPathPattern", "--findRelatedTests", "-o", "--onlyChanged", "--changedSince") ||
      plain(args).length > 0;
    return { name: "Jest", kind: "test", part };
  }
  if (name === "mocha") return { name: "Mocha", kind: "test", part: flag(args, "--grep", "-g", "--fgrep", "-f") };
  if (name === "node" && args[0] === "--test")
    return { name: "Node test", kind: "test", part: flag(args, "--test-name-pattern") };
  if (["npm", "pnpm", "yarn", "bun"].includes(name)) {
    let [script = "", ...more] = args[0] === "run" || args[0] === "run-script" ? args.slice(1) : args;
    if (name === "bun" && script === "test" && args[0] !== "run")
      return { name: "bun test", kind: "test", part: plain(more).length > 0 || flag(more, "-t", "--test-name-pattern") };
    if (script === "t") script = "test";
    const extra = more.indexOf("--") >= 0 ? more.slice(more.indexOf("--") + 1) : name === "npm" ? [] : more;
    if (flag(more, "--if-present") || flag(extra, "--watch", "--watchAll", "--listTests", "--collect-only", "--co")) return null;
    const command = name + (args[0] === "run" || args[0] === "run-script" ? " run " : " ") + script;
    if (/^test(?::[\w:-]+)?$/.test(script))
      return { name: command, label: "tests", kind: "test", part: plain(extra).length > 0 || flag(extra, "-t", "-k", "--testNamePattern") };
    if (/^(?:typecheck|type-check|types|check-types|tsc)(?::[\w-]+)?$/.test(script)) return { name: command, label: "types", kind: "types", part: false };
    if (/^lint(?::[\w-]+)?$/.test(script)) return flag(extra, "--fix") ? null : { name: command, label: "lint", kind: "lint", part: false };
    if (/^build(?::[\w-]+)?$/.test(script)) return { name: command, label: "build", kind: "build", part: false };
    if (/^(?:check|verify|ci|validate)(?::[\w-]+)?$/.test(script)) return { name: command, label: "scenario", kind: "script", part: false };
    return null;
  }
  if (name === "tsc") {
    if (flag(args, "--init", "--showConfig", "--watch", "-w", "--listFilesOnly", "-v")) return null;
    return { name: "tsc", label: "types", kind: "types", part: false };
  }
  if (name === "mypy" || name === "pyright") return { name, label: "types", kind: "types", part: false };
  if (name === "eslint" || name === "flake8" || name === "pylint" || name === "stylelint") {
    return flag(args, "--fix", "--fix-dry-run") ? null : { name, label: "lint", kind: "lint", part: false };
  }
  if (name === "ruff" && (args[0] === "check" || args[0] === undefined))
    return flag(args, "--fix") ? null : { name: "ruff", label: "lint", kind: "lint", part: false };
  if (name === "golangci-lint" && args[0] === "run") return { name: "golangci-lint", label: "lint", kind: "lint", part: false };
  if (name === "cargo") {
    const sub = args[0];
    if (sub === "test" || sub === "nextest") {
      if (flag(args, "--no-run")) return null;
      const filter = args.slice(1).filter((a, i, all) => !a.startsWith("-") && !/^-/.test(all[i - 1] ?? "") && a !== "run");
      return { name: "cargo test", kind: "test", part: filter.length > 0 };
    }
    if (sub === "clippy") return { name: "cargo clippy", label: "lint", kind: "lint", part: false };
    if (sub === "build" || sub === "check") return { name: "cargo " + sub, label: "build", kind: "build", part: false };
    return null;
  }
  if (name === "go") {
    const sub = args[0];
    if (sub === "test") {
      const run = args.findIndex((a) => a === "-run" || a.startsWith("-run="));
      const pattern = run < 0 ? "" : args[run].includes("=") ? args[run].split("=")[1] : (args[run + 1] ?? "");
      if (run >= 0 && /^(?:NONE|\^\$|XXX_NONE)$/.test(pattern)) return null;
      const packages = args.slice(1).filter((a, i, all) => !a.startsWith("-") && !/^-(?:run|count|timeout|p|parallel|tags)$/.test(all[i - 1] ?? ""));
      return { name: "go test", kind: "test", part: run >= 0 || packages.some((p) => p !== "./...") };
    }
    if (sub === "vet") return { name: "go vet", label: "lint", kind: "lint", part: false };
    if (sub === "build") return { name: "go build", label: "build", kind: "build", part: false };
    return null;
  }
  if ((name === "make" || name === "just") && /^(?:test|tests|check|lint|build|typecheck|ci|verify)$/.test(args[0] ?? ""))
    return { name: name + " " + args[0], kind: args[0] === "build" ? "build" : args[0] === "lint" ? "lint" : "script", part: false };
  if (name === "bb" && args[0] === "plugin" && args[1] === "build") return { name: "bb plugin build", label: "build", kind: "build", part: false };
  if (["deno", "swift", "dotnet"].includes(name) && args[0] === "test") return { name: name + " test", kind: "test", part: false };
  if ((name === "mvn" || /gradlew?$/.test(name)) && /^(?:test|check|verify)$/.test(args[0] ?? ""))
    return { name: base + " " + args[0], kind: "test", part: false };
  if (name === "rspec" || name === "phpunit" || name === "tox" || name === "nox") return { name, kind: "test", part: plain(args).length > 0 };
  if (/[/]/.test(name) && /^(?:test|tests|check|checks|ci|verify|lint|typecheck|validate)(?:[-_][\w-]+)?(?:\.(?:sh|bash|zsh|py|js|mjs|ts))?$/.test(base))
    return { name: base, label: "script", kind: "script", part: false };
  return null;
}

type Summary = { passed: number | null; failed: number; ok: boolean };

/** Counts from a recognizable summary line of common runners. Only numbers leave the server. */
export function summary(output: string): Summary | null {
  const text = output.slice(-8000).replace(/\x1b\[[\d;?]*[A-Za-z]/g, "");
  let passed: number | null = null;
  let failed = 0;
  let ok = false;
  let found = false;
  const more = (n: string | undefined) => (n === undefined ? 0 : Number(n));
  for (const raw of text.split("\n")) {
    const line = raw.slice(0, 400);
    let m: RegExpExecArray | null;
    if ((m = /^\s*Tests?:?\s+(?:(\d+) failed\s*[,|]\s*)?(?:\d+ skipped\s*[,|]\s*)?(?:\d+ todo\s*[,|]\s*)?(\d+) passed/.exec(line))) {
      passed = Number(m[2]);
      failed = Math.max(failed, more(m[1]));
      found = true;
    } else if ((m = /^\s*Tests?:?\s+(\d+) failed\b/.exec(line))) {
      failed = Math.max(failed, Number(m[1]));
      found = true;
    } else if ((m = /^test result: \w+\. (\d+) passed; (\d+) failed/.exec(line))) {
      passed = (passed ?? 0) + Number(m[1]);
      failed += Number(m[2]);
      found = true;
    } else if ((m = /^# (pass|fail) (\d+)\s*$/.exec(line))) {
      if (m[1] === "pass") passed = Number(m[2]);
      else failed = Math.max(failed, Number(m[2]));
      found = true;
    } else if ((m = /^\s*(\d+) (passing|failing)\b/.exec(line))) {
      if (m[2] === "passing") passed = Number(m[1]);
      else failed = Math.max(failed, Number(m[1]));
      found = true;
    } else if (/^=+ /.test(line) || /^\d+ (?:passed|failed)\b.* in [\d.]+s/.test(line)) {
      let seen = false;
      let bad = 0;
      for (const [, n, word] of line.matchAll(/(\d+) (passed|failed|errors?)\b/g)) {
        seen = true;
        if (word === "passed") passed = Number(n);
        else bad += Number(n);
      }
      failed = Math.max(failed, bad);
      found ||= seen;
    } else if (/^ok\s+\S+/.test(line)) {
      ok = true;
      found = true;
    } else if (/^(?:FAIL\b|--- FAIL)/.test(line)) {
      failed += 1;
      found = true;
    } else if ((m = /^\s*(\d+) (?:tests? )?(passed|failed)\b/.exec(line))) {
      if (m[2] === "passed") passed = Number(m[1]);
      else failed = Math.max(failed, Number(m[1]));
      found = true;
    } else if ((m = /^Found (\d+) errors?\b/.exec(line)) || (m = /^✖ (\d+) problems?\b/.exec(line))) {
      failed = Math.max(failed, Number(m[1]));
      found = true;
    }
  }
  if (!found) return null;
  return { passed, failed, ok: ok || (passed !== null && passed > 0) };
}

/** Every check in one logged command, with what its result can rest on. */
export function checkResults(item: Command): Result[] {
  if (item.status !== "completed" && item.status !== "failed") return [];
  const segments = parse(item.command.trim());
  if (!segments?.length) return [];
  const found = segments.map((s) => recognize(s.words));
  if (!found.some(Boolean)) return [];
  const output = item.aggregatedOutput ?? "";
  // Claude Code records a failed command with code 1 and the real code in its output.
  const stated = /^\W{0,8}Exit code (\d{1,3})\b/.exec(output.slice(0, 200));
  const code = stated ? Number(stated[1]) : (item.exitCode ?? null);
  const failedRun = item.status === "failed" || (code !== null && code !== 0);
  const chain = segments.slice(0, -1).every((s) => s.op === "&&");
  const counts = summary(output);
  const results: Result[] = [];
  found.forEach((known, k) => {
    if (!known) return;
    const last = k === segments.length - 1;
    const alone = segments.slice(0, k).every((s) => setup(s.words));
    const rest = segments.slice(k + 1).some((s, i) => !found[k + 1 + i] && !reads(s));
    const test = known.kind === "test" || known.kind === "script";
    let result: Result["result"] = "unknown";
    let basis: Result["basis"] = "none";
    if (chain && failedRun && last && alone) [result, basis] = ["failed", "exit"];
    else if (counts && counts.failed > 0) [result, basis] = ["failed", "output"];
    else if (chain && !failedRun) [result, basis] = ["ok", "exit"];
    else if (counts?.ok && counts.failed === 0) [result, basis] = ["ok", "output"];
    results.push({
      name: known.name,
      label: known.label ?? "",
      result,
      basis,
      code: basis === "exit" ? code : null,
      passed: test && result === "ok" && counts?.passed ? counts.passed : null,
      failed: counts && counts.failed > 0 ? counts.failed : null,
      part: known.part,
      piped: !chain,
      rest,
    });
  });
  return results;
}

type Fact = Omit<Check, "anchor" | "afterEdit" | "afterCommand"> & { rest: boolean };
type EditFact = Evidence["edits"][number];
type Said = { seq: number; at: number; turn: string | null; titles: string[] | null; text: string };
type State = {
  at: number;
  parent: string | null | undefined;
  top: number;
  from: { seq: number; at: number } | null;
  facts: Fact[];
  edits: Map<string, Omit<EditFact, "anchor">>;
  lastEdit: number;
  lastOther: number;
  said: Said[];
  initial: Asked | null | undefined;
  texts: Map<number, Asked | null>;
  result?: Evidence;
};

/** Folds completed items: checks, edits at any depth, commands that may change files, replies. */
export function fold(state: State, events: Event[]) {
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.type !== "item/completed") continue;
    state.top = Math.max(state.top, e.seq);
    const item = e.data.item;
    const nested = !!item.parentToolCallId;
    if (item.type === "fileChange") {
      state.lastEdit = Math.max(state.lastEdit, e.seq);
      for (const change of item.changes.slice(0, 50)) {
        const path = change.movePath ?? change.path;
        state.edits.delete(path);
        state.edits.set(path, {
          seq: e.seq,
          at: e.createdAt,
          nested,
          file: excerpt(path.split(/[\\/]/).pop() ?? "", 100),
          kind: change.kind,
          failed: item.status !== "completed",
        });
      }
      while (state.edits.size > 60) state.edits.delete(state.edits.keys().next().value!);
    } else if (item.type === "commandExecution") {
      const found = checkResults(item);
      for (const r of found) state.facts.push({ ...r, seq: e.seq, at: e.createdAt, nested });
      if (!found.length && !readOnly(item.command.trim()))
        state.lastOther = Math.max(state.lastOther, e.seq);
      if (state.facts.length > 40) state.facts.splice(0, state.facts.length - 40);
    } else if (item.type === "agentMessage" && !nested && item.text.trim()) {
      state.said.push({
        seq: e.seq,
        at: e.createdAt,
        turn: e.scope.kind === "turn" ? e.scope.turnId : null,
        titles: formTitles(item.text),
        text: excerpt(item.text.split(/(?:```|~~~)/, 1)[0], 350),
      });
      if (state.said.length > 200) state.said.splice(0, state.said.length - 200);
    }
  }
}

/** The form still open after the latest task: a task turn's last reply settles it, a notice turn can only add one. */
export function openForm(said: Pick<Said, "seq" | "at" | "turn" | "titles">[], requests: Request[], after: number): Form | null {
  let form: Form | null = null;
  for (const m of said) {
    if (m.seq <= after) continue;
    if (m.titles) form = { titles: m.titles, seq: m.seq, at: m.at };
    else if (turnSender(requests, m.turn) !== "notice") form = null;
  }
  return form;
}

/** The same rule over the messages that follow a request, for a request older than the folded events. */
export async function findForm(threads: Threads, threadId: string, seq: number, requests: Request[], signal: AbortSignal) {
  const { after } = await threads.message({ threadId, seq, before: 0, after: 20, signal });
  const said = after
    .filter((m) => m.role === "assistant")
    .map((m) => ({ seq: m.messageSeq, at: m.createdAt, turn: m.turnId, titles: formTitles(m.text) }));
  return openForm(said, requests, seq);
}

function noticeOf(requests: Request[], turn: string | null): Notice {
  const mine = requests.filter((r) => r.turn === turn);
  if (mine.some((r) => r.kind.startsWith("child-"))) return "child";
  if (mine.some((r) => r.kind === "tool-result-delivered")) return "background";
  if (mine.some((r) => r.by === "thread")) return "thread";
  return "service";
}

const TEXT = 6000;
const FRESH = 10_000;

/** Reads the request, the replies and the log facts of one thread; reuses them for ten seconds unless forced. */
export function evidenceReader(log: RequestReader) {
  const cache = new Map<string, State>();
  const inflight = new Map<string, Promise<Evidence>>();

  async function refresh(threads: Threads, threadId: string, old: State | undefined, outer: AbortSignal) {
    const signal = AbortSignal.any([outer, AbortSignal.timeout(9000)]);
    const state: State = old
      ? { ...old, facts: [...old.facts], edits: new Map(old.edits), said: [...old.said], texts: new Map(old.texts) }
      : {
          at: 0,
          parent: undefined,
          top: 0,
          from: null,
          facts: [],
          edits: new Map(),
          lastEdit: 0,
          lastOther: 0,
          said: [],
          initial: undefined,
          texts: new Map(),
        };
    let incomplete = false;
    if (state.parent === undefined) state.parent = (await threads.get({ threadId, signal })).parentThreadId;
    const { list, complete } = await log(threads, threadId, state.parent, signal);
    async function text(seq: number, by: Asked["by"]): Promise<Asked | null> {
      if (state.texts.has(seq)) return state.texts.get(seq) ?? null;
      try {
        const { message } = await threads.message({ threadId, seq, before: 0, after: 0, signal });
        const value =
          message.role === "user" && message.turnRequest.status !== "rejected" && message.text.trim()
            ? {
                text: message.text.slice(0, TEXT).trim(),
                seq,
                at: message.createdAt,
                by,
                cut: message.text.length > TEXT,
                queued: message.turnRequest.status === "pending",
              }
            : null;
        if (value && !value.queued) state.texts.set(seq, value);
        return value;
      } catch {
        signal.throwIfAborted();
        incomplete = true;
        return null;
      }
    }
    if (state.initial === undefined) {
      const first = await threads.events.list({ threadId, signal, types: ["client/turn/requested"], order: "asc", limit: 10 });
      let found: Asked | null = null;
      for (const e of first) {
        if (e.type !== "client/turn/requested" || e.data.initiator === "system") continue;
        if (e.data.initiator === "agent" && (!e.data.senderThreadId || e.data.senderThreadId !== state.parent)) continue;
        const by = e.data.initiator === "user" ? "user" : "parent";
        found = await text(e.seq, by);
        if (found) break;
      }
      if (found || !incomplete) state.initial = found;
    }
    const initial = state.initial ?? null;
    const later = list.filter((r) => isTask(r) && !r.rejected && r.seq > (initial?.seq ?? 0)).slice(-3).reverse();
    const requests: Asked[] = [];
    for (const r of later) {
      const value = await text(r.seq, r.by === "user" ? "user" : "parent");
      if (value) requests.push(value);
    }
    if (!state.top) {
      const events = await threads.events.list({ threadId, signal, types: ["item/completed"], order: "desc", limit: 100, afterSeq: initial?.seq });
      fold(state, events);
      const oldest = events.at(-1);
      state.from = events.length === 100 && oldest ? { seq: oldest.seq, at: oldest.createdAt } : null;
      if (!events.length) state.top = initial?.seq ?? 1;
    } else {
      for (let page = 0; page < 3; page++) {
        const events = await threads.events.list({ threadId, signal, types: ["item/completed"], order: "asc", limit: 100, afterSeq: state.top });
        fold(state, events);
        if (events.length < 100) break;
      }
    }
    const latest = requests[0] ?? initial;
    const covered = !state.from || (latest !== null && latest.seq >= state.from.seq);
    let questions: Form | null = null;
    if (covered) questions = openForm(state.said, list, latest?.seq ?? 0);
    else if (latest) {
      try {
        questions = await findForm(threads, threadId, latest.seq, list, signal);
      } catch {
        signal.throwIfAborted();
        incomplete = true;
      }
    }
    const marks = [...new Set([...state.said.map((m) => m.seq), ...list.map((r) => r.seq), initial?.seq ?? 0])]
      .filter(Boolean)
      .sort((a, b) => b - a);
    const anchor = (seq: number) => marks.find((m) => m <= seq) ?? null;
    const checks = [...state.facts].reverse().slice(0, 8).map(({ rest, ...c }) => ({
      ...c,
      anchor: anchor(c.seq),
      afterEdit: state.lastEdit > c.seq,
      afterCommand: rest || state.lastOther > c.seq,
    }));
    const edits = [...state.edits.values()].reverse().slice(0, 12).map((e) => ({ ...e, anchor: anchor(e.seq) }));
    const said = state.said.at(-1);
    const after = said ? turnSender(list, said.turn) : null;
    const result: Evidence = {
      id: threadId,
      at: Date.now(),
      initial,
      requests,
      scanned: { count: list.length, complete },
      reply: said
        ? { text: said.text, seq: said.seq, at: said.at, after, notice: after === "notice" ? noticeOf(list, said.turn) : "" }
        : null,
      questions,
      edits,
      checks,
      from: state.from,
      limited: state.facts.length > 8 || state.edits.size > 12 || state.from !== null,
      incomplete,
    };
    state.at = Date.now();
    state.result = result;
    cache.delete(threadId);
    if (cache.size >= 30) cache.delete(cache.keys().next().value!);
    cache.set(threadId, state);
    return result;
  }

  return function read(threads: Threads, threadId: string, force: boolean, signal: AbortSignal): Promise<Evidence> {
    const old = cache.get(threadId);
    if (old?.result && !force && Date.now() - old.at < FRESH) return Promise.resolve(old.result);
    const underway = inflight.get(threadId);
    if (underway) return underway;
    const job = refresh(threads, threadId, old, signal).finally(() => inflight.delete(threadId));
    inflight.set(threadId, job);
    return job;
  };
}
