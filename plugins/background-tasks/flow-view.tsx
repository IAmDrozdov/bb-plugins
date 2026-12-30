// A command as a picture: the files that go in, its steps, the files and output that come out, and the text of the chosen ones.
import { experimental_copyToClipboard, experimental_FileLink as FileLink, experimental_SourceCode as SourceCode } from "@get-bb/plugin-sdk/app";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { boardOf, emptyOutput, isLeftRunning, LIVE_MS, outputNote, pickOutput, pickSource, sourceNote, wantMode, type Board, type Edge, type NodeKey, type Note, type OutputPick, type OutputRead, type SourcePick } from "./flow-model";
import { FollowTail } from "./follow-tail";
import { AnimatedHeight, EASE, useNow } from "./motion";
import type { FileFact, Flow, FlowFile, TaskDetail } from "./shared";
import type { Strings } from "./strings";
import { cleanTerminalText, formatBytes, type OutputBuffer, type ShownText } from "./text";
import { useStrings } from "./use-strings";

/** From this width the board has three columns and both texts are open side by side. */
const WIDE_PX = 760;
/** The board scrolls past this share of the tab, and past the second one when unfolded. */
const BOARD_SHARE = 0.46;
const UNFOLDED_SHARE = 0.8;
/** A board this little too tall is shown whole. */
const BOARD_SLACK_PX = 56;

const CSS = `
@keyframes bbt-flow { to { stroke-dashoffset: -14; } }
@keyframes bbt-in { from { opacity: 0; transform: scale(0.96); } }
@keyframes bbt-fade { from { opacity: 0; } }
.bbt-live { stroke-dasharray: 5 9; animation: bbt-flow 0.9s linear infinite; }
.bbt-node { animation: bbt-in 350ms ${EASE} backwards; }
.bbt-pane { animation: bbt-fade 250ms ease-out backwards; }
@media (prefers-reduced-motion: reduce) { .bbt-live, .bbt-node, .bbt-pane { animation: none; } }
`;

const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

type Glyph = "script" | "data" | "log" | "terminal" | "loop" | "branch" | "lock";
const GLYPHS: Record<Glyph, ReactNode> = {
  script: <><path d="M4 1.75h5L12.25 5v8.25a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1V2.75a1 1 0 0 1 1-1Z" /><path d="M6.4 7.6 4.9 9.1l1.5 1.5M8.8 7.6l1.5 1.5-1.5 1.5" /></>,
  data: <><path d="M4 1.75h5L12.25 5v8.25a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1V2.75a1 1 0 0 1 1-1Z" /><path d="M8.75 1.75V5.2h3.4" /></>,
  log: <><path d="M4 1.75h5L12.25 5v8.25a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1V2.75a1 1 0 0 1 1-1Z" /><path d="M5.2 6.5h2.6M5.2 8.9h4.6M5.2 11.3h3.4" /></>,
  terminal: <><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" /><path d="m4.6 6 2 2-2 2M8.4 10.2h3" /></>,
  loop: <><path d="M13 7.5A5 5 0 0 0 4 4.8L2.75 6.2M3 8.5a5 5 0 0 0 9 2.7l1.25-1.4" /><path d="M2.75 3.2v3h3M13.25 12.8v-3h-3" /></>,
  branch: <><circle cx="4" cy="3.5" r="1.5" /><circle cx="4" cy="12.5" r="1.5" /><circle cx="12" cy="5.5" r="1.5" /><path d="M4 5v6M12 7c0 2.5-3 2.6-6.5 4.4" /></>,
  lock: <><rect x="3" y="7" width="10" height="6.75" rx="1.5" /><path d="M5.25 7V5a2.75 2.75 0 0 1 5.5 0v2" /></>,
};

function Mark({ glyph, className }: { glyph: Glyph; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={cn("size-4 shrink-0", className)} fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
      {GLYPHS[glyph]}
    </svg>
  );
}

/** An element's inner size; `mounted` says when one that comes later is there. */
function useSize(ref: RefObject<HTMLElement | null>, mounted = true): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const measure = () => setSize((now) => (now.width === element.clientWidth && now.height === element.clientHeight ? now : { width: element.clientWidth, height: element.clientHeight }));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, mounted]);
  return size;
}

export interface FlowPicks {
  source: SourcePick;
  output: OutputPick;
}

interface Chosen {
  key: string | null;
  source: SourcePick | null;
  output: OutputPick | null;
}

/** What is open in the two texts: the reader's choice, else the main script and the main output. */
export function useFlowPicks(flow: Flow | null, key: string | null, facts: readonly (FileFact | null)[], task: TaskDetail | null, hasTerminalText: boolean) {
  const board = useMemo(() => (flow === null ? null : boardOf(flow, facts, hasTerminalText)), [flow, facts, hasTerminalText]);
  // Picks name files by number, so they only hold for the reading of the command they were made on.
  const [chosen, setChosen] = useState<Chosen>({ key, source: null, output: null });
  const { source, output } = chosen.key === key ? chosen : { source: null, output: null };
  const choose = (pick: Partial<Chosen>) => setChosen((now) => ({ ...(now.key === key ? now : { source: null, output: null }), ...pick, key }));
  // Once the open output holds something it stays open, however the others grow.
  const kept = useRef<OutputPick | null>(null);
  const keptFor = useRef(key);
  if (keptFor.current !== key) {
    keptFor.current = key;
    kept.current = null;
  }
  if (flow === null || board === null) return null;
  const startedAt = task?.startedAt ?? null;
  // Until the machine has answered, the log the command names is the best guess.
  const answered = facts.length > 0 || !flow.files.some((file) => file.path !== null);
  const holds = (pick: OutputPick | null) => pick !== null && (pick.kind === "terminal" ? hasTerminalText : (facts[pick.file]?.size ?? 0) > 0);
  if (!answered) kept.current = null;
  else if (!holds(kept.current)) kept.current = pickOutput(flow, board, facts, startedAt, hasTerminalText);
  const shown = output ?? kept.current ?? pickOutput(flow, board, facts, startedAt, false);
  const picks: FlowPicks = { output: shown, source: source ?? pickSource(flow, board, facts, shown) };
  return { board, picks, setSource: (pick: SourcePick) => choose({ source: pick }), setOutput: (pick: OutputPick) => choose({ output: pick }) };
}

interface FlowViewProps {
  flow: Flow;
  board: Board;
  picks: FlowPicks;
  setSource: (pick: SourcePick) => void;
  setOutput: (pick: OutputPick) => void;
  task: TaskDetail;
  facts: readonly (FileFact | null)[];
  /** When the facts arrived, by this client's clock. */
  factsAt: number;
  texts: ReadonlyMap<number, ShownText>;
  terminal: OutputBuffer;
  terminalRead: OutputRead;
  /** When the command last printed something of its own. */
  printedAt: number | null;
  hostId: string | null;
}

export function FlowView(props: FlowViewProps) {
  const t = useStrings();
  const { flow, board, picks, setSource, setOutput } = props;
  const root = useRef<HTMLDivElement>(null);
  const { width, height } = useSize(root);
  const wide = width >= WIDE_PX;
  const content = useRef<HTMLDivElement>(null);
  const boardHeight = useSize(content, width > 0).height;
  const [diagram, setDiagram] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  const limit = Math.max(120, Math.round(height * BOARD_SHARE));
  const overflows = boardHeight > limit + BOARD_SLACK_PX;
  const [narrowSide, setNarrowSide] = useState<"source" | "output">("output");
  const pickSourceNode = (pick: SourcePick) => {
    setSource(pick);
    setNarrowSide("source");
  };
  const pickOutputNode = (pick: OutputPick) => {
    setOutput(pick);
    setNarrowSide("output");
  };
  const sourceId = picks.source.kind === "file" ? picks.source.file : null;
  const sourceLabel = sourceId === null ? t.command :
    flow.steps.some(step => step.scripts.includes(sourceId)) ? t.script : t.input;
  const sourcePane = <SourcePane key="source" {...props} />;
  const outputPane = <OutputPane key="output" {...props} />;
  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col gap-3">
      <style>{CSS}</style>
      {width === 0 ? null : (
        <>
          <div className="relative shrink-0">
            {!wide && (
              <button type="button" className={cn("flex w-full items-center gap-2 rounded-md py-1 text-xs text-muted-foreground hover:text-foreground pointer-coarse:min-h-11", focusRing)}
                aria-expanded={diagram} onClick={() => setDiagram(!diagram)}>
                <span aria-hidden>{diagram ? "⌄" : "›"}</span>{t.diagram}
                <span className="ml-auto tabular-nums">{t.fileCount(board.sources.length + board.outputs.length)}</span>
              </button>
            )}
            <AnimatedHeight collapsed={!wide && !diagram} limit={wide ? (overflows ? (unfolded ? Math.round(height * UNFOLDED_SHARE) : limit) : undefined) : limit}
              scroll className="rounded-xl bg-muted/30">
              <div ref={content}>
                <BoardView {...props} wide={wide} active={wide ? null : narrowSide} onSource={pickSourceNode} onOutput={pickOutputNode} />
              </div>
            </AnimatedHeight>
            {wide && overflows ? (
              <button
                type="button"
                aria-expanded={unfolded}
                onClick={() => setUnfolded((value) => !value)}
                className={cn("absolute bottom-2 left-1/2 -translate-x-1/2 cursor-pointer rounded-full border border-border bg-background px-2.5 py-1 text-xs text-foreground shadow-sm hover:border-foreground/25", focusRing)}
              >
                {unfolded ? t.collapseDiagram : t.expandDiagram}
              </button>
            ) : null}
          </div>
          {wide ? (
            <div className="grid min-h-0 flex-1 grid-cols-2 gap-3">
              {sourcePane}
              {outputPane}
            </div>
          ) : (
            <>
              <Segments
                value={narrowSide}
                onChange={setNarrowSide}
                options={[
                  { value: "output", label: t.output },
                  { value: "source", label: sourceLabel },
                ]}
              />
              <PickFile board={board} side={narrowSide} picks={picks} source={setSource} output={setOutput} />
              {narrowSide === "source" ? sourcePane : outputPane}
            </>
          )}
        </>
      )}
      <span className="sr-only">{t.diagramSummary(board.steps.length, board.sources.length + board.outputs.length)}</span>
    </div>
  );
}

function PickFile({ board, side, picks, source, output }: Pick<FlowViewProps, "board" | "picks"> & {
  side: "source" | "output";
  source: (pick: SourcePick) => void;
  output: (pick: OutputPick) => void;
}) {
  const t = useStrings();
  const input = side === "source";
  const files = input ? board.sources : board.outputs;
  const pick = picks[side];
  const alternative = input ? t.command : board.terminal !== null ? t.taskOutput : null;
  const singleFile = input ? pick.kind === "file" : alternative === null;
  if (!files.length || (files.length === 1 && singleFile)) return null;
  return (
    <select aria-label={input ? t.chooseInput : t.chooseOutput}
      className="min-w-0 shrink-0 rounded-md border border-border bg-background px-2 py-1 text-xs pointer-coarse:min-h-11 pointer-coarse:text-base"
      value={pick.kind === "file" ? pick.file : ""}
      onChange={({ target: { value } }) => {
        if (input) source(value === "" ? { kind: "command", step: null } : { kind: "file", file: Number(value) });
        else output(value === "" ? { kind: "terminal" } : { kind: "file", file: Number(value) });
      }}>
      {alternative && <option value="">{alternative}</option>}
      {files.map(({ file }) => <option key={file.id} value={file.id}>{file.label}</option>)}
    </select>
  );
}

function Segments<T extends string>({ value, onChange, options }: { value: T; onChange: (value: T) => void; options: { value: T; label: string }[] }) {
  const t = useStrings();
  const index = options.findIndex((option) => option.value === value);
  return (
    <div role="group" aria-label={t.whatToShow} className="relative grid shrink-0 grid-cols-2 rounded-lg bg-muted p-0.5">
      <span
        aria-hidden="true"
        className="absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-md bg-background shadow-sm transition-transform duration-300 motion-reduce:transition-none"
        style={{ transform: `translateX(${index * 100}%)`, transitionTimingFunction: EASE }}
      />
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          className={cn("relative min-w-0 cursor-pointer pointer-coarse:min-h-11 truncate rounded-md px-3 py-1 text-xs font-medium", focusRing, option.value === value ? "text-foreground" : "text-muted-foreground")}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

// The board

interface BoardViewProps extends FlowViewProps {
  wide: boolean;
  /** In a narrow tab only one text is open, so only its node is marked. */
  active: "source" | "output" | null;
  onSource: (pick: SourcePick) => void;
  onOutput: (pick: OutputPick) => void;
}

function terminalNote(buffer: OutputBuffer, read: OutputRead, running: boolean, live: boolean, t: Strings): Note {
  if (read === "unread") return { tone: "faint", text: t.notRead };
  if (read === "missing" && !running) return { tone: "faint", text: t.deleted };
  if (buffer.text === "") return { tone: "faint", text: t.empty };
  const size = buffer.trimmed ? t.tailShown : formatBytes(new TextEncoder().encode(buffer.text).length, t);
  return live ? { tone: "live", text: t.writing(size) } : { tone: "plain", text: size };
}

function BoardView({ flow, board, picks, task, facts, factsAt, terminal, terminalRead, printedAt, wide, active, onSource, onOutput }: BoardViewProps) {
  const t = useStrings();
  const now = useNow();
  const waited = Math.max(0, now - factsAt);
  const nodes = useRef(new Map<NodeKey, HTMLElement>());
  const box = useRef<HTMLDivElement>(null);
  const keep = (key: NodeKey) => (element: HTMLElement | null) => {
    if (element === null) nodes.current.delete(key);
    else nodes.current.set(key, element);
  };
  const [pointed, setPointed] = useState<NodeKey | null>(null);
  const sourceKey: NodeKey | null = active === "output" ? null : picks.source.kind === "file" ? `file:${picks.source.file}` : picks.source.step === null ? null : `step:${picks.source.step}`;
  const outputKey: NodeKey | null = active === "source" ? null : picks.output.kind === "file" ? `file:${picks.output.file}` : "terminal";
  const notes = new Map<NodeKey, Note>();
  for (const { file } of board.sources) notes.set(`file:${file.id}`, sourceNote(flow, file, facts[file.id], task, t));
  for (const { file } of board.outputs) notes.set(`file:${file.id}`, outputNote(file, facts[file.id], task, waited, t, isLeftRunning(flow, file.id)));
  const running = task.state === "running";
  notes.set("terminal", terminalNote(terminal, terminalRead, running, running && printedAt !== null && now - printedAt < LIVE_MS, t));
  const hasSources = board.sources.length > 0;

  const fileNode = (file: FlowFile, side: "source" | "output") => {
    const key: NodeKey = `file:${file.id}`;
    const script = file.inline !== null || flow.steps.some((step) => step.scripts.includes(file.id));
    return (
      <NodeCard
        compact={!wide}
        key={key}
        refer={keep(key)}
        glyph={facts[file.id]?.status === "hidden" ? "lock" : script ? "script" : side === "output" || /\.(log|txt|out)$/i.test(file.label) ? "log" : "data"}
        label={file.inline === null ? file.label : t.codeFor(file.label)}
        title={facts[file.id]?.shown ?? file.path ?? file.label}
        note={notes.get(key)!}
        selected={key === sourceKey || key === outputKey}
        onPoint={(on) => setPointed(on ? key : null)}
        onSelect={() => (side === "source" ? onSource({ kind: "file", file: file.id }) : onOutput({ kind: "file", file: file.id }))}
      />
    );
  };
  const terminalNode = (
    <NodeCard
      compact={!wide}
      key="terminal"
      refer={keep("terminal")}
      glyph="terminal"
      label={t.taskOutput}
      title={t.taskOutputHint}
      note={notes.get("terminal")!}
      selected={outputKey === "terminal"}
      onPoint={(on) => setPointed(on ? "terminal" : null)}
      onSelect={() => onOutput({ kind: "terminal" })}
    />
  );

  return (
    <div className={wide ? "p-4" : "p-2.5"}>
      <div
        ref={box}
        className={cn("relative", wide ? "grid justify-center gap-y-2" : "flex flex-col gap-1.5")}
        style={wide ? { columnGap: 64, gridTemplateColumns: `${hasSources ? "minmax(0, 280px) " : ""}minmax(0, 460px) minmax(0, 280px)` } : undefined}
      >
        {board.steps.map(({ step, quiet }, row) => {
          const sources = board.sources.filter((placed) => placed.row === row).map(({ file }) => fileNode(file, "source"));
          const outputs = board.outputs.filter((placed) => placed.row === row).map(({ file }) => fileNode(file, "output"));
          if (board.terminal === row) outputs.push(terminalNode);
          const column = (index: number) => (wide ? { gridRow: row + 1, gridColumn: hasSources ? index : index - 1 } : undefined);
          return [
            sources.length === 0 ? null : (
              <div key={`in-${row}`} style={column(1)} className={cn("flex min-w-0 flex-col justify-center", wide ? "gap-2" : "relative gap-1.5 pl-6")}>
                {wide ? null : <Turn way="in" />}
                {sources}
              </div>
            ),
            <div key={`step-${row}`} style={column(2)} className="flex min-w-0 flex-col justify-center">
              <StepCard
                refer={keep(`step:${row}`)}
                step={step}
                quiet={quiet}
                first={row === 0}
                selected={sourceKey === `step:${row}`}
                onPoint={(on) => setPointed(on ? `step:${row}` : null)}
                onSelect={() => onSource({ kind: "command", step: row })}
              />
            </div>,
            outputs.length === 0 ? null : (
              <div key={`out-${row}`} style={column(3)} className={cn("flex min-w-0 flex-col justify-center", wide ? "gap-2" : "relative gap-1.5 pl-6")}>
                {wide ? null : <Turn way="out" />}
                {outputs}
              </div>
            ),
          ];
        })}
        {wide ? <Edges box={box} nodes={nodes} edges={board.edges} notes={notes} running={running} lit={[pointed, sourceKey, outputKey]} /> : null}
      </div>
    </div>
  );
}

const TONE: Record<Note["tone"], string> = { live: "text-blue-600 dark:text-blue-400", plain: "text-muted-foreground", warn: "text-amber-600 dark:text-amber-400", faint: "text-muted-foreground/70" };

interface NodeProps {
  refer: (element: HTMLElement | null) => void;
  selected: boolean;
  onSelect: () => void;
  onPoint: (on: boolean) => void;
}

const selectable = (selected: boolean) =>
  cn(
    "bbt-node cursor-pointer border text-left transition-[background-color,border-color,box-shadow] duration-200",
    focusRing,
    selected ? "border-blue-500/70 bg-blue-500/[0.07] shadow-[0_0_0_3px_rgb(59_130_246/0.12)]" : "border-border bg-background shadow-[0_1px_2px_rgb(0_0_0/0.04)] hover:border-foreground/25",
  );

const pointing = (onPoint: (on: boolean) => void) => ({ onMouseEnter: () => onPoint(true), onMouseLeave: () => onPoint(false), onFocus: () => onPoint(true), onBlur: () => onPoint(false) });

/** A file or the task's output; `compact` puts its state on the same line. */
function NodeCard({ refer, glyph, label, title, note, compact, selected, onSelect, onPoint }: NodeProps & { glyph: Glyph; label: string; title: string; note: Note; compact: boolean }) {
  return (
    <button ref={refer} type="button" title={title} aria-pressed={selected} onClick={onSelect} {...pointing(onPoint)} className={cn("flex w-full min-w-0 items-center gap-2.5 rounded-xl px-3", compact ? "py-1" : "py-2", selectable(selected))}>
      <Mark glyph={glyph} className={selected || note.tone === "live" ? "text-blue-600 dark:text-blue-400" : "text-muted-foreground"} />
      <span className={cn("flex min-w-0 flex-1", compact ? "items-center justify-between gap-3" : "flex-col")}>
        <span className="truncate text-[13px] font-medium leading-5 text-foreground">{label}</span>
        <span className={cn("flex min-w-0 items-center gap-1.5 text-xs leading-4 tabular-nums", compact && "shrink-0", TONE[note.tone])}>
          {note.tone === "live" ? <span aria-hidden="true" className="size-1.5 shrink-0 animate-pulse rounded-full bg-blue-500 motion-reduce:animate-none" /> : null}
          <span className="truncate">{note.text}</span>
        </span>
      </span>
    </button>
  );
}

/** In a narrow tab: files above a step lead down into it, files below come out of it. */
function Turn({ way }: { way: "in" | "out" }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 16" className={cn("absolute left-1.5 h-4 w-3 text-foreground/35", way === "in" ? "bottom-0" : "top-1")} fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
      <path d={way === "in" ? "M11 3H6a3 3 0 0 0-3 3v8M.5 11.5 3 14l2.5-2.5" : "M3 1v5a3 3 0 0 0 3 3h5M8.5 6.5 11 9l-2.5 2.5"} />
    </svg>
  );
}

const JOINER = { then: "", and: "&&", or: "||" } as const;

function StepCard({ refer, step, quiet, first, selected, onSelect, onPoint }: NodeProps & { step: Flow["steps"][number]; quiet: boolean; first: boolean }) {
  const t = useStrings();
  const [head, ...rest] = step.stages;
  const textOf = ({ program, text }: Flow["steps"][number]["stages"][number]) => (program === ":" && text === "" ? t.clearFile : text);
  const glyph: Glyph | null = step.kind === "loop" ? "loop" : step.kind === "branch" ? "branch" : null;
  const joiner = first ? "" : JOINER[step.joiner];
  return (
    <button
      ref={refer}
      type="button"
      aria-pressed={selected}
      title={t.showStep}
      onClick={onSelect}
      {...pointing(onPoint)}
      className={cn("flex min-w-0 items-center gap-2 rounded-xl px-3", quiet ? "max-w-full self-start py-1" : "w-full py-2", selectable(selected), quiet && !selected && "border-transparent bg-transparent shadow-none")}
    >
      {joiner === "" ? null : (
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground/70" title={step.joiner === "and" ? t.ifSucceeded : t.ifFailed}>
          {joiner}
        </span>
      )}
      {glyph === null ? null : <Mark glyph={glyph} className="text-muted-foreground" />}
      <span className={cn("min-w-0 flex-1 break-words font-mono text-xs leading-5", quiet ? "line-clamp-1 text-muted-foreground" : "line-clamp-2 text-foreground")}>
        {textOf(head!)}
        {rest.map((stage, index) => (
          <span key={index} className="text-muted-foreground">
            {" | "}
            {textOf(stage)}
          </span>
        ))}
      </span>
      {step.background ? <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{t.inBackground}</span> : null}
    </button>
  );
}

// Arrows

interface Line {
  key: string;
  edge: Edge;
  path: string;
  head: string;
}

interface EdgesProps {
  box: RefObject<HTMLDivElement | null>;
  nodes: RefObject<Map<NodeKey, HTMLElement>>;
  edges: readonly Edge[];
  notes: ReadonlyMap<NodeKey, Note>;
  running: boolean;
  lit: readonly (NodeKey | null)[];
}

/** Draws the arrows between measured nodes, and again whenever one of them moves or resizes. */
function Edges({ box, nodes, edges, notes, running, lit }: EdgesProps) {
  const [lines, setLines] = useState<Line[]>([]);
  const signature = edges.map((edge) => `${edge.from}>${edge.to}`).join(" ");
  // Not a layout effect: those run before the box around this layer has its ref.
  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    const draw = () => setLines(layLines(nodes.current, edges));
    draw();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    for (const node of nodes.current.values()) observer.observe(node);
    return () => observer.disconnect();
    // The edges are the same while their signature is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box, nodes, signature]);
  const isLit = (edge: Edge) => lit.includes(edge.from) || lit.includes(edge.to);
  const sorted = [...lines].sort((one, other) => Number(isLit(one.edge)) - Number(isLit(other.edge)));
  return (
    <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full overflow-visible">
      {sorted.map(({ key, edge, path, head }) => {
        const live = running && edge.sole && notes.get(edge.to)?.tone === "live";
        return (
          <g key={key} className={cn("transition-colors duration-200", live || isLit(edge) ? "text-blue-500" : "text-foreground/25")} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d={path} opacity={live ? 0.3 : 1} strokeDasharray={edge.kind === "errors" ? "2 4" : undefined} />
            {live ? <path d={path} className="bbt-live" strokeWidth="2" /> : null}
            <path d={head} />
          </g>
        );
      })}
    </svg>
  );
}

const GAP = 3;

function layLines(nodes: ReadonlyMap<NodeKey, HTMLElement>, edges: readonly Edge[]): Line[] {
  // Offsets within the positioned box: unlike client rectangles, they ignore a node's entrance animation.
  // So nothing between the box and a node may be positioned in the wide layout.
  const rect = (key: NodeKey) => {
    const node = nodes.get(key);
    return node === undefined ? undefined : { left: node.offsetLeft, right: node.offsetLeft + node.offsetWidth, top: node.offsetTop, height: node.offsetHeight };
  };
  type Rect = NonNullable<ReturnType<typeof rect>>;
  type End = { line: number; other: number; place: (y: number) => void };
  const ports = new Map<string, End[]>();
  const points: { edge: Edge; x1: number; y1: number; x2: number; y2: number }[] = [];
  for (const edge of edges) {
    const from = rect(edge.from);
    const to = rect(edge.to);
    if (from === undefined || to === undefined) continue;
    const rightward = from.left < to.left;
    const point = { edge, x1: rightward ? from.right : from.left, y1: 0, x2: rightward ? to.left : to.right, y2: 0 };
    const index = points.push(point) - 1;
    const port = (key: NodeKey, side: string, other: Rect, place: End["place"]) => {
      const name = `${key}|${side}`;
      ports.set(name, [...(ports.get(name) ?? []), { line: index, other: other.top + other.height / 2, place }]);
    };
    port(edge.from, rightward ? "right" : "left", to, (y) => (point.y1 = y));
    port(edge.to, rightward ? "left" : "right", from, (y) => (point.y2 = y));
  }
  // Several arrows on one side share its height, in the order of where they lead.
  for (const [name, ends] of ports) {
    const node = rect(name.split("|")[0] as NodeKey)!;
    ends.sort((one, other) => one.other - other.other || one.line - other.line);
    ends.forEach((end, index) => end.place(node.top + (node.height * (index + 1)) / (ends.length + 1)));
  }
  // A short step's arrow runs along its own row to the column's edge, clear of the cards below and above.
  const column = Math.max(0, ...[...nodes.keys()].filter((key) => key.startsWith("step:")).map((key) => rect(key)!.right));
  return points.map(({ edge, x1, y1, x2, y2 }) => {
    const way = x2 > x1 ? 1 : -1;
    const along = edge.from.startsWith("step:") && way === 1 && x1 < column;
    const back = edge.to.startsWith("step:") && way === -1 && x2 < column;
    const [start, end] = [(along ? column : x1) + GAP * way, (back ? column : x2) - GAP * way];
    const bend = Math.abs(end - start) * 0.5 * way;
    const tip = x2 - GAP * way;
    const round = (value: number) => Math.round(value * 10) / 10;
    return {
      key: `${edge.from}>${edge.to}:${edge.kind}`,
      edge,
      path: `M${round(x1 + GAP * way)} ${round(y1)}${along ? `H${round(start)}` : ""}C${round(start + bend)} ${round(y1)} ${round(end - bend)} ${round(y2)} ${round(end)} ${round(y2)}${back ? `H${round(tip)}` : ""}`,
      head: `M${round(tip - 4.5 * way)} ${round(y2 - 3.5)}L${round(tip)} ${round(y2)}L${round(tip - 4.5 * way)} ${round(y2 + 3.5)}`,
    };
  });
}

// The texts

function Pane({ glyph, title, meta, children, label }: { glyph: Glyph; title: ReactNode; meta?: ReactNode; children: ReactNode; label: string }) {
  return (
    <section aria-label={label} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background">
      <header className="flex min-h-9 pointer-coarse:min-h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <Mark glyph={glyph} className="text-muted-foreground" />
        <div className="min-w-0 flex-1 truncate text-xs">{title}</div>
        {meta}
      </header>
      {children}
    </section>
  );
}

const Message = ({ children }: { children: ReactNode }) => <p className="bbt-pane px-3 py-2.5 text-xs text-muted-foreground">{children}</p>;
const NoteText = ({ note }: { note: Note }) => <span className={cn("shrink-0 text-xs tabular-nums", TONE[note.tone])}>{note.text}</span>;

function FileTitle({ file, fact, hostId }: { file: FlowFile; fact: FileFact | null | undefined; hostId: string | null }) {
  const t = useStrings();
  const shown = fact?.shown ?? file.path ?? file.label;
  const [copy, setCopy] = useState<"copied" | "notCopied" | null>(null);
  useEffect(() => {
    if (copy === null) return;
    const timeout = setTimeout(() => setCopy(null), 1600);
    return () => clearTimeout(timeout);
  }, [copy]);
  const text = <span className="truncate font-medium text-foreground">{file.label}</span>;
  if (hostId === null || fact == null || fact.path === null || (fact.status !== "text" && fact.status !== "binary")) return <span title={shown} className="flex min-w-0">{text}</span>;
  const path = fact.path;
  const copyPath = async () => {
    try {
      await experimental_copyToClipboard({ text: path });
      setCopy("copied");
    } catch {
      setCopy("notCopied");
    }
  };
  return (
    <span className="flex min-w-0 items-center gap-1">
      <FileLink target={{ kind: "host", hostId, path }} title={t.open(shown)} className={cn("flex min-w-0 rounded underline-offset-2 hover:underline", focusRing)}>
        {text}
      </FileLink>
      <button type="button" title={copy === null ? t.copyPathOf(shown) : t[copy]} aria-label={t.copyPath} onClick={copyPath}
        className={cn("grid size-7 shrink-0 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:size-11", focusRing)}>
        <span aria-live="polite" className="sr-only">{copy === null ? "" : t[copy]}</span>
        {copy !== null ? <span aria-hidden>{copy === "copied" ? "✓" : "!"}</span> : (
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
            <rect x="5.5" y="5.5" width="9" height="9" rx="2" />
            <path d="M3.5 10.5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2" />
          </svg>
        )}
      </button>
    </span>
  );
}

function SourcePane(props: FlowViewProps) {
  const t = useStrings();
  const { flow, picks, facts, hostId, task } = props;
  if (picks.source.kind === "command") return <CommandPane flow={flow} step={picks.source.step} />;
  const file = flow.files[picks.source.file]!;
  if (file.inline !== null) {
    return (
      <Pane glyph="script" label={t.codeFromCommand} title={<span className="font-medium">{t.codeForTitle(file.label)}</span>} meta={<NoteText note={sourceNote(flow, file, null, task, t)} />}>
        <Code key={file.id} content={file.inline.text} path={`inline.${EXTENSION[file.inline.language] ?? "txt"}`} />
      </Pane>
    );
  }
  return (
    <Pane glyph={flow.steps.some((step) => step.scripts.includes(file.id)) ? "script" : wantMode(flow, file.id) === "whole" ? "data" : "log"} label={t.file(file.label)} title={<FileTitle file={file} fact={facts[file.id]} hostId={hostId} />} meta={<NoteText note={sourceNote(flow, file, facts[file.id], task, t)} />}>
      <FileBody {...props} file={file} />
    </Pane>
  );
}

const EXTENSION: Record<string, string> = { python: "py", javascript: "js", typescript: "ts", bash: "sh", sql: "sql", ruby: "rb", perl: "pl", applescript: "applescript" };

function OutputPane(props: FlowViewProps) {
  const { flow, board, picks, facts, factsAt, hostId, task, terminal, terminalRead } = props;
  const t = useStrings();
  const now = useNow();
  if (picks.output.kind === "terminal") {
    const written = board.outputs.filter(({ file }) => flow.steps.some((step) => step.writes.some((write) => write.file === file.id && write.stream !== "err")));
    const elsewhere = terminalRead === "found" && written.length > 0;
    const empty = elsewhere ? t.outputElsewhere(written.map(({ file }) => file.label).join(", ")) : emptyOutput(terminalRead, task.state === "running", t);
    return (
      <Pane glyph="terminal" label={t.taskOutput} title={<span className="font-medium">{t.taskOutput}</span>}>
        <Tail key="terminal" buffer={terminal} empty={empty} label={t.taskOutput} />
      </Pane>
    );
  }
  const file = flow.files[picks.output.file]!;
  return (
    <Pane glyph="log" label={t.file(file.label)} title={<FileTitle file={file} fact={facts[file.id]} hostId={hostId} />} meta={<NoteText note={outputNote(file, facts[file.id], task, Math.max(0, now - factsAt), t, isLeftRunning(flow, file.id))} />}>
      <FileBody {...props} file={file} />
    </Pane>
  );
}

function FileBody({ flow, facts, texts, task, file }: FlowViewProps & { file: FlowFile }) {
  const t = useStrings();
  const fact = facts[file.id];
  const text = texts.get(file.id);
  if (file.path === null) return <Message>{t.noPath}</Message>;
  if (fact === null || fact === undefined) return <Message>{t.loading}</Message>;
  if (fact.status === "missing") return <Message>{task.state === "running" ? t.fileNotYet : t.fileMissing}</Message>;
  if (fact.status === "hidden") return <Message>{t.secretUnread}</Message>;
  if (fact.status === "binary") return <Message>{t.binary}</Message>;
  if (fact.status === "other") return <Message>{t.notRegularFile}</Message>;
  if (text === undefined) return <Message>{t.loading}</Message>;
  if (text.mode === "tail") return <Tail key={file.id} buffer={text.buffer} empty={t.fileEmpty} label={t.textOfFile(file.label)} />;
  if (text.text === "") return <Message>{t.fileEmpty}</Message>;
  return <Code key={file.id} content={text.text} path={flow.files[file.id]!.label} note={text.truncated ? t.startShown : undefined} />;
}

function Code({ content, path, note }: { content: string; path: string; note?: string }) {
  const t = useStrings();
  return (
    <div className="bbt-pane min-h-0 flex-1 overflow-auto text-xs" tabIndex={0} aria-label={t.textOf(path)}>
      <SourceCode content={content} path={path} overflow="wrap" />
      {note === undefined ? null : <p className="px-3 py-2 text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

function Tail({ buffer, empty, label }: { buffer: OutputBuffer; empty: string; label: string }) {
  const t = useStrings();
  const text = useMemo(() => cleanTerminalText(buffer.text), [buffer.text]);
  return (
    <FollowTail version={buffer.revision} label={label} bare>
      {buffer.trimmed ? <p className="px-3 pt-2 text-xs text-muted-foreground">{t.endShown}</p> : null}
      {text === "" ? <Message>{empty}</Message> : <pre className="bbt-pane whitespace-pre-wrap break-words px-3 py-2.5 font-mono text-xs leading-5 text-foreground">{text}</pre>}
    </FollowTail>
  );
}

/** The whole command, with the chosen step marked and in view. */
function CommandPane({ flow, step }: { flow: Flow; step: number | null }) {
  const t = useStrings();
  const box = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLElement>(null);
  const chosen = step === null ? null : (flow.steps[step] ?? null);
  useEffect(() => {
    if (box.current === null || mark.current === null) return;
    const [outer, inner] = [box.current.getBoundingClientRect(), mark.current.getBoundingClientRect()];
    if (inner.top >= outer.top && inner.bottom <= outer.bottom) return;
    box.current.scrollTop += inner.top - outer.top - 12;
  }, [step]);
  return (
    <Pane glyph="terminal" label={t.command} title={<span className="font-medium">{t.command}</span>}>
      <div ref={box} className="min-h-0 flex-1 overflow-auto" tabIndex={0} aria-label={t.commandText}>
        <pre className="bbt-pane whitespace-pre-wrap break-words px-3 py-2.5 font-mono text-xs leading-5 text-foreground">
          {chosen === null ? (
            flow.command
          ) : (
            <>
              <span className="text-muted-foreground">{flow.command.slice(0, chosen.start)}</span>
              <mark ref={mark} className="rounded bg-blue-500/15 text-foreground">
                {flow.command.slice(chosen.start, chosen.end)}
              </mark>
              <span className="text-muted-foreground">{flow.command.slice(chosen.end)}</span>
            </>
          )}
        </pre>
      </div>
    </Pane>
  );
}
