// The side panel tab of one background task: what it runs, how it is doing, and its output.
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { experimental_useAppPanel, experimental_useTabVisible, useRpc, type ExperimentalThreadActionTabProps } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { emptyOutput, wantMode, type OutputRead } from "./flow-model";
import { FlowView, useFlowPicks } from "./flow-view";
import { FollowTail } from "./follow-tail";
import { AnimatedHeight, useNow } from "./motion";
import { TASK_TAB, tabTitle } from "./open-request";
import type { rpcContract } from "./server";
import type { FileFact, FileWant, Flow, OutputCursor, RunningTask, TaskDetail, View } from "./shared";
import { appendOutput, cleanTerminalText, EMPTY_OUTPUT, formatCount, formatDuration, formatElapsed, mergeSteps, mergeTexts, withoutTrailer, type OutputBuffer, type ShownStep, type ShownText } from "./text";

const POLL_MS = 1000;
const SLOW_POLL_MS = 3000;
/** Reads after the task ended, to take the output it wrote last. */
const FINAL_READS = 2;
/** How often and how many times a command that could not be taken apart is asked for again. */
const FLOW_RETRY_MS = 5000;
const FLOW_TRIES = 5;
/** An ended task's file written this recently may still grow: something it left running fills it. */
const LEFT_RUNNING_MS = 60_000;
/** Reads while bb settles a task that left its running list without an end event yet. */
const SETTLING_READS = 20;

interface TaskParams {
  threadId: string;
  itemId: string;
}

export function parseParams(params: unknown): TaskParams | null {
  if (typeof params !== "object" || params === null || Array.isArray(params)) return null;
  const { threadId, itemId } = params as Record<string, unknown>;
  const ok = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200;
  return ok(threadId) && ok(itemId) ? { threadId, itemId } : null;
}

interface State {
  task: TaskDetail | null;
  loaded: boolean;
  cursor: OutputCursor | null;
  output: OutputBuffer;
  read: OutputRead;
  prompt: string | null;
  steps: ShownStep[];
  nextKey: number;
  outputError: string | null;
  error: string | null;
  /** The reading of the command that `facts` and `texts` number their files by. */
  flowKey: string | null;
  /** The state of a command's files by id, and when it arrived. */
  facts: readonly (FileFact | null)[];
  factsAt: number;
  texts: ReadonlyMap<number, ShownText>;
  /** When the command last printed something, as far as this view saw. */
  printedAt: number | null;
}

export const INITIAL: State = {
  task: null,
  loaded: false,
  cursor: null,
  output: EMPTY_OUTPUT,
  read: "unread",
  prompt: null,
  steps: [],
  nextKey: 0,
  outputError: null,
  error: null,
  flowKey: null,
  facts: [],
  factsAt: 0,
  texts: new Map(),
  printedAt: null,
};

type Action = { type: "view"; view: View } | { type: "error"; message: string };

export function reduce(state: State, action: Action): State {
  if (action.type === "error") return { ...state, loaded: true, error: action.message };
  const { view } = action;
  const next: State = { ...state, loaded: true, error: null, task: view.task ?? state.task, outputError: view.outputError };
  if (view.flowKey !== null && view.flowKey !== state.flowKey) Object.assign(next, { flowKey: view.flowKey, facts: [], factsAt: 0, texts: new Map() });
  if (view.files !== null) {
    const { facts } = next;
    next.facts = sameFacts(facts, view.files.facts) ? facts : view.files.facts;
    next.factsAt = next.facts === facts ? next.factsAt : Date.now();
    next.texts = mergeTexts(next.texts, view.files.texts);
  }
  const output = view.output;
  if (output === null) return next;
  if (!output.chunk.found) return { ...next, read: state.read === "found" ? "found" : "missing" };
  if (output.kind === "command") {
    const { chunk } = output;
    return {
      ...next,
      read: "found",
      cursor: { kind: "command", offset: chunk.cursor },
      output: appendOutput(state.output, chunk.text, chunk.reset, chunk.skippedBytes > 0),
      printedAt: !chunk.reset && chunk.text !== "" ? Date.now() : state.printedAt,
    };
  }
  const { chunk } = output;
  const merged = mergeSteps(chunk.reset ? [] : state.steps, chunk.steps, state.nextKey);
  return {
    ...next,
    read: "found",
    cursor: { kind: "agent", cursor: chunk.cursor },
    prompt: chunk.reset ? chunk.prompt : state.prompt,
    steps: merged.steps,
    nextKey: merged.nextKey,
    output: { ...state.output, trimmed: (chunk.reset ? false : state.output.trimmed) || chunk.skippedBytes > 0 },
  };
}

/** Nothing changed but the files' age, which the client's own clock carries on. */
function sameFacts(one: readonly (FileFact | null)[], other: readonly (FileFact | null)[]): boolean {
  return one.length === other.length && one.every((fact, index) => fact?.status === other[index]?.status && fact?.size === other[index]?.size && fact?.modifiedAt === other[index]?.modifiedAt);
}

/** The reads that bring the open files up to date. */
function wantsOf(files: readonly Pick<FileWant, "file" | "mode">[], texts: ReadonlyMap<number, ShownText>): FileWant[] {
  return files.map(({ file, mode }) => {
    const held = texts.get(file);
    if (mode === "tail") return { mode, file, cursor: held?.mode === "tail" ? held.cursor : null };
    return { mode, file, version: held?.mode === "whole" ? held.version : null };
  });
}

const isEnded = (task: TaskDetail | null) => task !== null && task.state !== "running" && task.state !== "unknown";

/** Files open in the view, and those the command fills; null until its flow is known. */
interface Open {
  flowKey: string;
  files: readonly Pick<FileWant, "file" | "mode">[];
  written: ReadonlySet<number>;
}

const keyOf = (open: Open | null) => (open === null ? null : [open.flowKey, ...open.files.map(({ file, mode }) => `${file}:${mode}`)].join(" "));

/** Reads the task, its new output and its open files once a second while the tab is showing and the task runs. */
function useTaskView(threadId: string, itemId: string, open: Open | null) {
  const rpc = useRpc<typeof rpcContract>();
  const visible = experimental_useTabVisible();
  const [state, dispatch] = useReducer(reduce, INITIAL);
  const held = useRef(state);
  held.current = state;
  const opened = useRef(open);
  opened.current = open;
  const openKey = keyOf(open);
  const after = useRef({ ended: 0, settling: 0, gone: false });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!visible || after.current.gone) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      let delay = POLL_MS;
      try {
        const { flowKey = null, files = null, written } = opened.current ?? {};
        const wants = files === null ? null : wantsOf(files, held.current.texts);
        const view = await rpc.call("view", { threadId, itemId, cursor: held.current.cursor, wants, flowKey });
        if (!live) return;
        dispatch({ type: "view", view });
        if (view.task === null) after.current.gone = true;
        else if (isEnded(view.task)) after.current.ended++;
        else if (view.task.state === "unknown") after.current.settling++;
        if (view.outputError !== null) delay = SLOW_POLL_MS;
        if (isEnded(view.task) && written !== undefined && after.current.ended >= FINAL_READS && leftRunning(view, written)) {
          after.current.ended = FINAL_READS;
          delay = SLOW_POLL_MS;
        }
      } catch (cause) {
        if (!live) return;
        dispatch({ type: "error", message: cause instanceof Error ? cause.message : String(cause) });
        delay = SLOW_POLL_MS;
      }
      const { ended, settling, gone } = after.current;
      if (gone || ended > FINAL_READS || settling > SETTLING_READS) return;
      timer = setTimeout(tick, delay);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [rpc, threadId, itemId, visible, revision, openKey]);
  const retry = () => {
    after.current = { ended: 0, settling: 0, gone: false };
    setRevision((value) => value + 1);
  };
  return { state, retry };
}

/** A file an ended task fills was written after its end, a moment ago. */
function leftRunning(view: View, written: ReadonlySet<number>): boolean {
  const endedAt = view.task?.endedAt ?? null;
  if (view.files === null || endedAt === null) return false;
  return view.files.facts.some((fact, file) => written.has(file) && fact !== null && fact.ageMs !== null && fact.ageMs < LEFT_RUNNING_MS && fact.modifiedAt !== null && fact.modifiedAt > endedAt);
}

interface FlowAnswer {
  flow: Flow | null;
  key: string | null;
  hostId: string | null;
}

/** The command taken apart; undefined while it is being asked for. `current` is the key the server reads it by now. */
function useFlow(threadId: string, itemId: string, command: string | null, current: string | null): FlowAnswer | undefined {
  const rpc = useRpc<typeof rpcContract>();
  const [answer, setAnswer] = useState<FlowAnswer>();
  const [tries, setTries] = useState(0);
  const settled = answer?.flow != null && answer.hostId !== null && (current === null || current === answer.key);
  // Asked again when the command's text turns up, too: its event can land after the task's own.
  useEffect(() => {
    if (settled) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      if (command !== null && tries < FLOW_TRIES) timer = setTimeout(() => setTries((value) => value + 1), FLOW_RETRY_MS);
    };
    rpc.call("flow", { threadId, itemId }).then(
      (next) => {
        if (!live) return;
        setAnswer(next);
        if (next.flow === null || next.hostId === null) again();
      },
      () => {
        if (!live) return;
        setAnswer((held) => held ?? { flow: null, key: null, hostId: null });
        again();
      },
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [rpc, threadId, itemId, command, current, settled, tries]);
  return answer;
}

const STATE_LABEL: Record<TaskDetail["state"], string> = {
  running: "Выполняется",
  completed: "Завершена",
  failed: "Ошибка",
  stopped: "Остановлена",
  unknown: "Завершается",
};

function StatusLine({ task }: { task: TaskDetail }) {
  const now = useNow();
  const running = task.state === "running";
  const failed = task.state === "failed" || (task.exitCode !== null && task.exitCode !== 0);
  const parts: string[] = [STATE_LABEL[task.state]];
  if (task.exitCode !== null) parts.push(`код ${task.exitCode}`);
  if (task.startedAt !== null) {
    if (running) parts.push(formatElapsed(now - task.startedAt));
    else if (task.endedAt !== null) parts.push(formatDuration(task.endedAt - task.startedAt));
  }
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs", failed ? "text-destructive" : "text-muted-foreground")} role="status">
      <span
        aria-hidden="true"
        className={cn(
          "size-2 shrink-0 rounded-full",
          running ? "animate-pulse bg-blue-500 motion-reduce:animate-none" : failed ? "bg-destructive" : "bg-muted-foreground/50",
        )}
      />
      {parts.join(" · ")}
    </span>
  );
}

const STOP_SETTLE_MS = 10_000;

function StopButton({ threadId, task }: { threadId: string; task: TaskDetail }) {
  const rpc = useRpc<typeof rpcContract>();
  const [open, setOpen] = useState(false);
  const [stoppedAt, setStoppedAt] = useState<number | null>(null);
  const now = useNow();
  // A task that keeps running after a stop gets its button back, so the stop can be tried again.
  const stopping = stoppedAt !== null && now - stoppedAt < STOP_SETTLE_MS;
  if (task.state !== "running" || !task.stoppable) return null;
  const what = task.kind === "command" ? "фоновую команду" : "фонового агента";
  const stop = async () => {
    setStoppedAt(Date.now());
    try {
      const result = await rpc.call("stop", { threadId, itemId: task.itemId });
      if (result.message !== null) toast.info(result.message);
      if (!result.stopped) setStoppedAt(null);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause));
      setStoppedAt(null);
    }
    setOpen(false);
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" variant="outline" size="sm" disabled={stopping} onClick={() => setOpen(true)}>
        <Icon name="Square" />
        {stopping ? "Останавливаю…" : "Остановить"}
      </Button>
      <DialogContent hideCloseButton className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Остановить {what}?</DialogTitle>
          <DialogDescription className="line-clamp-3 break-words">{task.description}</DialogDescription>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">Тред и его остальные задачи продолжат работу.</p>
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              Отмена
            </Button>
          </DialogClose>
          <Button type="button" variant="destructive" disabled={stopping} onClick={() => void stop()}>
            Остановить
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A block of long text that shows its start and unfolds on request, with the height animated. */
function Foldable({ label, text, mono }: { label: string; text: string; mono?: boolean }) {
  const [open, setOpen] = useState(false);
  const inner = useRef<HTMLPreElement>(null);
  const [overflows, setOverflows] = useState(false);
  const LIMIT = 96;
  useLayoutEffect(() => {
    const element = inner.current;
    if (element === null) return;
    const check = () => setOverflows(element.scrollHeight > LIMIT + 4);
    check();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [text]);
  return (
    <section className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">{label}</h3>
        {overflows ? (
          <button type="button" className="cursor-pointer rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" onClick={() => setOpen((value) => !value)}>
            {open ? "Свернуть" : "Показать всё"}
          </button>
        ) : null}
      </div>
      <AnimatedHeight limit={open ? undefined : LIMIT} className="rounded-lg border border-border bg-muted/40">
        <pre ref={inner} className={cn("whitespace-pre-wrap break-words px-3 py-2 text-xs leading-5", mono ? "font-mono" : "font-sans")}>
          {text}
        </pre>
      </AnimatedHeight>
    </section>
  );
}

function CommandOutput({ state }: { state: State }) {
  const text = useMemo(() => cleanTerminalText(state.output.text), [state.output.text]);
  return (
    <FollowTail version={state.output.revision} label="Вывод команды">
      {state.output.trimmed ? <p className="px-3 pt-2 text-xs text-muted-foreground">Показан конец вывода.</p> : null}
      {text === "" ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">{emptyOutput(state.read, state.task?.state === "running")}</p>
      ) : (
        <pre className="whitespace-pre-wrap break-words px-3 py-2 font-mono text-xs leading-5 text-foreground">{text}</pre>
      )}
    </FollowTail>
  );
}

const TOOL_ICON = { running: "Loader", ok: "Check", error: "X" } as const;

function StepItem({ step, ended }: { step: ShownStep; ended: boolean }) {
  if (step.kind === "tool") {
    const status = step.status === "running" && ended ? null : step.status;
    return (
      <li className="flex min-w-0 items-start gap-2 text-xs leading-5">
        <span className={cn("mt-0.5 inline-flex size-4 shrink-0 items-center justify-center", status === "error" ? "text-destructive" : "text-muted-foreground")} aria-label={status === "error" ? "ошибка" : status === "ok" ? "готово" : status === "running" ? "выполняется" : undefined}>
          {status === null ? null : <Icon name={TOOL_ICON[status]} className={cn("size-3.5", status === "running" && "animate-spin motion-reduce:animate-none")} />}
        </span>
        <span className="shrink-0 font-mono text-muted-foreground">{step.tool}</span>
        <span className="min-w-0 break-words text-foreground">{step.text}</span>
      </li>
    );
  }
  if (step.kind === "report") {
    return (
      <li className="rounded-lg border border-border bg-background px-3 py-2">
        <h4 className="mb-1 text-xs font-medium text-muted-foreground">Отчёт</h4>
        <p className="whitespace-pre-wrap break-words text-sm leading-6">{step.text}</p>
      </li>
    );
  }
  return <li className="whitespace-pre-wrap break-words text-sm leading-6 text-foreground">{step.text}</li>;
}

function AgentProgress({ state }: { state: State }) {
  const ended = isEnded(state.task);
  return (
    <FollowTail version={state.nextKey * 3 + state.steps.filter((step) => step.kind === "tool" && step.status !== "running").length} label="Ход работы агента">
      {state.output.trimmed ? <p className="px-3 pt-2 text-xs text-muted-foreground">Показаны последние шаги.</p> : null}
      {state.steps.length === 0 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">{state.read === "found" ? "Агент ещё ничего не сделал." : "Журнал агента ещё не появился."}</p>
      ) : (
        <ol className="flex flex-col gap-2 px-3 py-2">
          {state.steps.map((step) => (
            <StepItem key={step.key} step={step} ended={ended} />
          ))}
        </ol>
      )}
    </FollowTail>
  );
}

function TaskView({ threadId, itemId }: TaskParams) {
  const [open, setOpen] = useState<Open | null>(null);
  const { state, retry } = useTaskView(threadId, itemId, open);
  const { task } = state;
  const answer = useFlow(threadId, itemId, task?.command ?? null, state.flowKey);
  const flow = answer?.flow ?? null;
  const flowKey = answer?.key ?? null;
  const printed = useMemo(() => ({ ...state.output, text: withoutTrailer(state.output.text) }), [state.output]);
  const view = useFlowPicks(flow, flowKey, state.facts, task, printed.text !== "");
  let shown: Open | null = null;
  if (flow !== null && flowKey !== null && view !== null) {
    const files = [view.picks.source, view.picks.output].flatMap((pick) => (pick.kind === "file" && flow.files[pick.file]!.path !== null ? [{ file: pick.file, mode: wantMode(flow, pick.file) }] : []));
    shown = { flowKey, files, written: new Set(flow.steps.flatMap((step) => step.writes.map((write) => write.file))) };
  }
  const openKey = keyOf(shown);
  useEffect(() => {
    if (openKey !== null) setOpen(shown);
    // The same files are open while their key is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKey]);
  const message = state.error ?? state.outputError;
  // The box keeps its last message while it folds away.
  const [shownMessage, setShownMessage] = useState(message);
  if (message !== null && message !== shownMessage) setShownMessage(message);
  if (!state.loaded) return <p className="p-4 text-sm text-muted-foreground">Загружаю…</p>;
  if (task === null) {
    return (
      <div className="flex flex-col gap-3 p-4 text-sm">
        <p className="text-muted-foreground">{state.error ?? "Задача не найдена: её нет среди работающих и в событиях треда."}</p>
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={retry}>
          Повторить
        </Button>
      </div>
    );
  }
  const usage = task.usage;
  const summaryLine = task.state === "running" || task.kind !== "command" ? null : summaryOf(task.summary, task.description);
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4">
      <header className="flex flex-col gap-2">
        <div className="flex items-start gap-2">
          <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center text-muted-foreground" aria-hidden="true">
            <Icon name={task.kind === "command" ? "Terminal" : "Bot"} className="size-4" />
          </span>
          <h2 className="min-w-0 flex-1 break-words text-sm font-medium leading-5">{task.description}</h2>
        </div>
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-2 pl-7">
          <div className="flex min-w-0 flex-col gap-0.5">
            <StatusLine task={task} />
            {task.agentLabel !== null ? <span className="text-xs text-muted-foreground">{task.agentLabel}</span> : null}
          </div>
          <StopButton threadId={threadId} task={task} />
        </div>
      </header>
      {task.kind === "command" && answer !== undefined && flow === null && task.command !== null ? <Foldable label="Команда" text={task.command} mono /> : null}
      {task.kind === "agent" && state.prompt !== null ? <Foldable label="Задание" text={state.prompt} /> : null}
      {/* The live region stays outside the collapsing box, so the message is announced when it appears. */}
      <p className="sr-only" role="alert">
        {message ?? ""}
      </p>
      <AnimatedHeight collapsed={message === null}>
        <div className="flex items-start justify-between gap-2 rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">
          <span className="min-w-0 break-words">{shownMessage}</span>
          {state.error !== null ? (
            <button type="button" className="shrink-0 cursor-pointer text-foreground underline-offset-2 hover:underline" onClick={retry}>
              Повторить
            </button>
          ) : null}
        </div>
      </AnimatedHeight>
      {task.kind === "agent" ? (
        <AgentProgress state={state} />
      ) : answer === undefined ? (
        <p className="flex-1 text-xs text-muted-foreground">Разбираю команду…</p>
      ) : flow === null || view === null ? (
        <CommandOutput state={state} />
      ) : (
        <FlowView
          flow={flow}
          board={view.board}
          picks={view.picks}
          setSource={view.setSource}
          setOutput={view.setOutput}
          task={task}
          facts={state.facts}
          factsAt={state.factsAt}
          texts={state.texts}
          terminal={printed}
          terminalRead={state.read}
          printedAt={state.printedAt}
          hostId={answer?.hostId ?? null}
        />
      )}
      {/* Grows in when the task ends; the negative margin takes back the gap while it is empty. */}
      <AnimatedHeight collapsed={usage === null && summaryLine === null} className="-mt-3 shrink-0">
        <div className="flex flex-col gap-2 pt-3 text-xs text-muted-foreground">
          {usage !== null ? (
            <p>
              Токенов: {formatCount(usage.totalTokens)} · инструментов: {formatCount(usage.toolUses)} · {formatDuration(usage.durationMs)}
            </p>
          ) : null}
          {summaryLine !== null ? <p className="break-words">{summaryLine}</p> : null}
        </div>
      </AnimatedHeight>
    </div>
  );
}

/** Opened without a task: the thread's running tasks to pick from. */
function TaskPicker({ threadId }: { threadId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const panel = experimental_useAppPanel();
  const [tasks, setTasks] = useState<RunningTask[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    rpc.call("tasks", { threadIds: [threadId] }).then(
      (result) => live && setTasks(result.threads[threadId] ?? []),
      (cause: unknown) => live && setError(cause instanceof Error ? cause.message : String(cause)),
    );
    return () => {
      live = false;
    };
  }, [rpc, threadId]);
  if (error !== null) return <p className="p-4 text-sm text-destructive">{error}</p>;
  if (tasks === null) return <p className="p-4 text-sm text-muted-foreground">Загружаю…</p>;
  if (tasks.length === 0) return <p className="p-4 text-sm text-muted-foreground">Сейчас у треда нет фоновых команд и агентов.</p>;
  return (
    <ul className="flex flex-col gap-1 p-3">
      {tasks.map((task) => (
        <li key={task.itemId}>
          <button
            type="button"
            className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={() => panel.openTab({ tab: TASK_TAB, params: { threadId, itemId: task.itemId }, title: tabTitle(task.description) })}
          >
            <Icon name={task.kind === "command" ? "Terminal" : "Bot"} className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{task.description}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function TaskTab({ threadId, params }: ExperimentalThreadActionTabProps) {
  const parsed = parseParams(params);
  // A tab carried into another thread's panel (a fork) offers that thread's own tasks, never the original's.
  if (parsed === null || parsed.threadId !== threadId) return <TaskPicker threadId={threadId} />;
  return <TaskView key={`${parsed.threadId}\n${parsed.itemId}`} threadId={parsed.threadId} itemId={parsed.itemId} />;
}

const PLAIN_END = /^Background command "[^]*" (completed \(exit code -?\d+\)|failed with exit code -?\d+)$/;

/** bb's end summary of a command, unless it only repeats the description and the exit code shown above. */
export function summaryOf(summary: string | null, description: string): string | null {
  if (summary !== null && PLAIN_END.test(summary.trim())) return null;
  const line = summary?.split("\n", 1)[0]?.trim() ?? "";
  return line === "" || line === description.trim() ? null : line;
}
