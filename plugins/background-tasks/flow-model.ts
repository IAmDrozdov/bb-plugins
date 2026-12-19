// What the flow view shows, worked out from a command's flow and the state of its files. Pure.
import type { FileFact, FileWant, Flow, FlowFile, FlowStep, TaskDetail } from "./shared";
import { formatBytes, formatElapsed } from "./text";

export type NodeKey = `file:${number}` | `step:${number}` | "terminal";

export interface Edge {
  from: NodeKey;
  to: NodeKey;
  /** `run` starts the file, `read` takes it in, `write` fills it; `errors` is what goes wrong, not the output. */
  kind: "run" | "read" | "write" | "errors";
  /** The only step that could be filling its target: when the target grows, this arrow is the one at work. */
  sole: boolean;
}

export interface Placed {
  file: FlowFile;
  /** The step it stands beside. */
  row: number;
}

export interface Board {
  steps: { step: FlowStep; quiet: boolean }[];
  /** Files that go in: scripts, code from the command, data it only reads. */
  sources: Placed[];
  /** Files the command fills. */
  outputs: Placed[];
  /** The row of the task's own output, or null when nothing goes there. */
  terminal: number | null;
  edges: Edge[];
}

/** Steps that only wait, tidy or note something down. */
const QUIET = new Set(["sleep", "uptime", "echo", "printf", "mkdir", "rm", "rmdir", "date", "chmod", "touch", "kill", "pkill", "pgrep", "wait", ":", "ls"]);
const isQuiet = (step: FlowStep) => step.kind === "run" && step.scripts.length === 0 && step.reads.length === 0 && step.stages.every((stage) => QUIET.has(stage.program));

const exists = (fact: FileFact | null | undefined) => fact !== null && fact !== undefined && fact.status !== "missing" && fact.status !== "other";

/** A file the command only might use is shown once the machine says it exists. */
export const isShown = (file: FlowFile, facts: readonly (FileFact | null)[]) => file.sure || exists(facts[file.id]);

export function boardOf(flow: Flow, facts: readonly (FileFact | null)[], hasTerminalText: boolean): Board {
  const steps = flow.steps.map((step) => ({ step, quiet: isQuiet(step) }));
  const shown = flow.files.filter((file) => isShown(file, facts));
  const ids = new Set(shown.map((file) => file.id));
  const rowWhere = (test: (step: FlowStep) => boolean): number => {
    const loud = steps.findIndex(({ step, quiet }) => !quiet && test(step));
    return loud !== -1 ? loud : steps.findIndex(({ step }) => test(step));
  };
  const sources: Placed[] = [];
  const outputs: Placed[] = [];
  for (const file of shown) {
    const run = rowWhere((step) => step.scripts.includes(file.id));
    const written = rowWhere((step) => step.writes.some((write) => write.file === file.id));
    if (run !== -1) sources.push({ file, row: run });
    else if (written !== -1) outputs.push({ file, row: written });
    else sources.push({ file, row: Math.max(0, rowWhere((step) => step.reads.includes(file.id))) });
  }
  const printing = steps.filter(({ step }) => step.terminal === "out");
  const failing = steps.filter(({ step, quiet }) => step.terminal === "err" && !quiet);
  let terminal: number | null = null;
  if (printing.length > 0 || failing.length > 0 || hasTerminalText || outputs.length === 0) {
    const last = [...printing].reverse().find(({ quiet }) => !quiet) ?? printing[printing.length - 1] ?? failing[failing.length - 1] ?? steps[steps.length - 1]!;
    terminal = steps.indexOf(last);
  }
  const edges: Edge[] = [];
  steps.forEach(({ step, quiet }, index) => {
    const key: NodeKey = `step:${index}`;
    for (const id of step.scripts) if (ids.has(id)) edges.push({ from: `file:${id}`, to: key, kind: "run", sole: false });
    for (const id of step.reads) if (ids.has(id)) edges.push({ from: `file:${id}`, to: key, kind: "read", sole: false });
    for (const write of step.writes) if (ids.has(write.file)) edges.push({ from: key, to: `file:${write.file}`, kind: write.stream === "err" ? "errors" : "write", sole: false });
    if (terminal === null) return;
    if (step.terminal === "out") edges.push({ from: key, to: "terminal", kind: "write", sole: false });
    else if (step.terminal === "err" && !quiet) edges.push({ from: key, to: "terminal", kind: "errors", sole: false });
  });
  const filling = edges.filter((edge) => edge.kind === "write" && !steps[Number(edge.from.split(":")[1])]!.quiet);
  for (const edge of filling) edge.sole = filling.every((other) => other === edge || other.to !== edge.to);
  return { steps, sources, outputs, terminal, edges };
}

// What is open below the board

export type SourcePick = { kind: "file"; file: number } | { kind: "command"; step: number | null };
export type OutputPick = { kind: "file"; file: number } | { kind: "terminal" };

const LOG = /\.(log|txt|out|err)$|^[^.]+$/i;
/** A file written before the task started holds someone else's output. */
const START_SLACK_MS = 2_000;
export const isStale = (fact: FileFact | null | undefined, startedAt: number | null) =>
  fact?.modifiedAt != null && startedAt !== null && fact.modifiedAt < startedAt - START_SLACK_MS;

/** Where the task's main output is: the log it fills, else its own output. */
export function pickOutput(flow: Flow, board: Board, facts: readonly (FileFact | null)[], startedAt: number | null, hasTerminalText: boolean): OutputPick {
  const logs = board.outputs.filter(({ file }) => LOG.test(file.label) || flow.steps.some((step) => step.writes.some((write) => write.file === file.id && write.stream === "both")));
  const filled = logs.filter(({ file }) => facts[file.id]?.status === "text" && facts[file.id]!.size > 0 && !isStale(facts[file.id], startedAt));
  const newest = [...filled].sort((one, other) => (facts[other.file.id]!.modifiedAt ?? 0) - (facts[one.file.id]!.modifiedAt ?? 0))[0];
  if (newest !== undefined) return { kind: "file", file: newest.file.id };
  if (hasTerminalText) return { kind: "terminal" };
  const expected = logs[0] ?? (board.terminal === null ? board.outputs[0] : undefined);
  return expected === undefined ? { kind: "terminal" } : { kind: "file", file: expected.file.id };
}

/** The script behind the open output, else the first one, else the command itself. */
export function pickSource(flow: Flow, board: Board, facts: readonly (FileFact | null)[], output: OutputPick): SourcePick {
  const readable = (id: number) => flow.files[id]!.inline !== null || (flow.files[id]!.path !== null && (facts[id] == null || facts[id]!.status === "text"));
  const behind = flow.steps.filter((step) => (output.kind === "file" ? step.writes.some((write) => write.file === output.file) : step.terminal === "out"));
  for (const step of [...behind, ...flow.steps]) {
    const script = step.scripts.find((id) => readable(id) && board.sources.some((placed) => placed.file.id === id));
    if (script !== undefined) return { kind: "file", file: script };
  }
  const data = board.sources.find(({ file }) => readable(file.id) && facts[file.id]?.status === "text");
  return data === undefined ? { kind: "command", step: null } : { kind: "file", file: data.file.id };
}

const SOURCE_TEXT = /\.(sh|bash|zsh|py|mjs|cjs|jsx?|tsx?|rb|pl|go|rs|sql|md|html|css|ya?ml|toml|json|xml|ini|cfg|conf)$/i;

const isFilled = (flow: Flow, file: number) => flow.steps.some((step) => step.writes.some((write) => write.file === file));
const isRun = (flow: Flow, file: number) => flow.steps.some((step) => step.scripts.includes(file));

/** What goes into the command is read from its start, its logs from their growing end. */
export function wantMode(flow: Flow, file: number): FileWant["mode"] {
  const { label } = flow.files[file]!;
  if (isRun(flow, file) || SOURCE_TEXT.test(label)) return "whole";
  return isFilled(flow, file) || /\.(log|out|err)$/i.test(label) ? "tail" : "whole";
}

// How a file's state reads

/** Whether the task's own output was read: `missing` is the machine's word that its file is not there. */
export type OutputRead = "found" | "missing" | "unread";

export function emptyOutput(read: OutputRead, running: boolean): string {
  if (read === "unread") return "Вывод пока не прочитан.";
  if (read === "missing") return running ? "Файл вывода ещё не создан." : "Вывод уже удалён: Claude Code хранит его во временной папке.";
  return running ? "Вывода пока нет." : "Команда ничего не напечатала.";
}

export interface Note {
  tone: "live" | "plain" | "warn" | "faint";
  text: string;
}

export const LIVE_MS = 10_000;

/** A step sent to the background fills this file, so it may well outlive the task. */
export const isLeftRunning = (flow: Flow, file: number) => flow.steps.some((step) => step.background && step.writes.some((write) => write.file === file));

/** `waited` is the time since the fact arrived. */
export function outputNote(file: FlowFile, fact: FileFact | null | undefined, task: Pick<TaskDetail, "state" | "startedAt" | "endedAt">, waited: number, leftRunning = false): Note {
  const running = task.state === "running";
  if (file.path === null) return { tone: "faint", text: "путь неизвестен" };
  if (fact === null || fact === undefined) return { tone: "faint", text: "смотрю…" };
  if (fact.status === "missing") return { tone: "faint", text: running ? "ещё не создан" : "файла нет" };
  if (fact.status === "other") return { tone: "faint", text: "не обычный файл" };
  const size = formatBytes(fact.size);
  if (isStale(fact, task.startedAt)) return { tone: "faint", text: `${size} · старше запуска` };
  const age = (fact.ageMs ?? 0) + waited;
  if (running) return age < LIVE_MS ? { tone: "live", text: `${size} · пишется` } : { tone: "plain", text: `${size} · ${formatElapsed(age)} назад` };
  if (task.endedAt !== null && fact.modifiedAt !== null && fact.modifiedAt > task.endedAt + 5_000) {
    return age < LIVE_MS ? { tone: "live", text: `${size} · ещё пишется` } : { tone: leftRunning ? "plain" : "warn", text: leftRunning ? `${size} · дописан фоном` : `${size} · изменён после конца` };
  }
  return { tone: "plain", text: fact.size === 0 ? "пустой" : size };
}

export function sourceNote(flow: Flow, file: FlowFile, fact: FileFact | null | undefined, task: Pick<TaskDetail, "startedAt">): Note {
  if (file.inline !== null) return { tone: "plain", text: `из команды · ${formatLines(file.inline.text)}` };
  if (file.path === null) return { tone: "faint", text: "путь неизвестен" };
  if (fact === null || fact === undefined) return { tone: "faint", text: "смотрю…" };
  if (fact.status === "missing") return { tone: "faint", text: "файла уже нет" };
  if (fact.status === "other") return { tone: "faint", text: "не обычный файл" };
  if (fact.status === "hidden") return { tone: "faint", text: "секрет, не показываю" };
  const size = formatBytes(fact.size);
  // A script edited since the start is not the text that ran; one the command wrote itself is.
  const edited = fact.modifiedAt !== null && task.startedAt !== null && fact.modifiedAt > task.startedAt + START_SLACK_MS;
  if (edited && isRun(flow, file.id) && !isFilled(flow, file.id)) return { tone: "warn", text: `${size} · изменён после запуска` };
  return { tone: "plain", text: size };
}

function formatLines(text: string): string {
  const count = text.split("\n").length;
  const tens = count % 100;
  const ones = count % 10;
  const word = tens >= 11 && tens <= 14 ? "строк" : ones === 1 ? "строка" : ones >= 2 && ones <= 4 ? "строки" : "строк";
  return `${count} ${word}`;
}
