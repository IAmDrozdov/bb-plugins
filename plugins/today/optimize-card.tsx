// «Оптимизировать» inside «Нагрузка»: what holds the game back, what can be let go, how much that frees, and the way back.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { formatBytes } from "./disk-model";
import { message } from "./live";
import { coverHint } from "./optimize-hint";
import { freed, groupItems, type Load, type Mode, type OptimizeItem, type OptimizeView, type Preset } from "./optimize-model";
import { Fold, Placeholder, Problem, Section, Segmented } from "./section";
import type { rpcContract } from "./server";

const POLL_MS = 5_000;
const BUSY_POLL_MS = 1_200;
/** Apps and threads beyond this wait behind «Ещё N». */
const ROWS = 8;
const motion = "duration-[350ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none";
const PRESETS: { title: string; id: Preset | "none" }[] = [
  { title: "Играю и работаю", id: "work" },
  { title: "Только игра", id: "game" },
  { title: "Ничего", id: "none" },
];
const GROUPS: Record<OptimizeItem["kind"], string> = { window: "Окно bb", thread: "Треды", stand: "Стенды без работающего треда", app: "Программы" };
const clock = new Intl.DateTimeFormat("ru", { hour: "2-digit", minute: "2-digit" });

const digits = (value: number, most: number) => value.toLocaleString("ru-RU", { maximumFractionDigits: most });
function plural(n: number, one: string, few: string, many: string) {
  const tens = n % 100;
  const ones = n % 10;
  return `${n} ${tens >= 11 && tens <= 14 ? many : ones === 1 ? one : ones >= 2 && ones <= 4 ? few : many}`;
}

/** What a position of the switch does. A finished thread is only unloaded: the next message wakes it. */
function modeWord({ kind, working }: Pick<OptimizeItem, "kind" | "working">, mode: Mode): string {
  if (mode === "keep") return "Как есть";
  if (mode === "soft") return kind === "window" ? "Убрать" : "Тише";
  return kind === "app" ? "Закрыть" : kind === "stand" ? "Погасить" : working ? "Стоп" : "Выгрузить";
}
function doneWord({ kind, mode, held }: { kind: OptimizeItem["kind"]; mode: Mode; held: boolean }): string {
  if (mode === "soft") return kind === "window" ? "Без анимации" : "Тише";
  return kind === "app" ? "Закрыто" : kind === "stand" ? "Остановлен" : held ? "На паузе" : "Выгружен, проснётся от сообщения";
}

function note(item: OptimizeItem): string {
  const stands = item.stands.map((stand) => `стенд ${stand.name}: ${plural(stand.containers, "контейнер", "контейнера", "контейнеров")}`);
  if (item.kind === "window") return "Точки перестанут мигать. Помогает, когда bb на экране рядом с игрой";
  if (item.kind === "thread") return [item.working ? "Работает" : "Закончил, но держит память", ...stands].join(" · ");
  if (item.kind === "stand") return [plural(item.stands[0]?.containers ?? 0, "контейнер", "контейнера", "контейнеров"), item.owner === null ? "живого треда нет" : item.working ? `«${item.owner}» ждёт и продолжит с ним` : `«${item.owner}» не работает`].join(" · ");
  return item.id === "app:com.docker.docker" ? "Закроется, когда все стенды погашены" : "";
}

function takes(item: OptimizeItem): string {
  return [item.gpu >= 1 ? `видео ${digits(item.gpu, 0)} %` : null, item.cpu >= 1 ? `${digits(item.cpu, 0)} % ядра` : null, item.kind !== "window" && item.mem > 0 ? formatBytes(item.mem) : null].filter(Boolean).join(" · ");
}

export function headline(view: OptimizeView): string {
  const { machine } = view;
  if (machine === null) return "Читаю, что занято…";
  if (view.limit === "gpu") return `Упёрлась видеокарта: занята на ${digits(machine.gpu ?? 0, 0)} %`;
  if (view.limit === "mem") return `Не хватает памяти: занято ${formatBytes(machine.memUsed)} из ${formatBytes(machine.memTotal)}`;
  if (view.limit === "cpu") return `Упёрся процессор: занято ${digits(machine.cpu, 1)} из ${machine.cores} ядер`;
  return "Запас есть: ни один ресурс не упёрся";
}

/** Reads what can be let go every few seconds while it shows, more often while something is being done. */
export function useOptimize(shown: boolean) {
  const rpc = useRpc<typeof rpcContract>();
  const [view, setView] = useState<OptimizeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const newest = useRef(0);
  const read = useCallback(async () => {
    const mine = ++newest.current;
    try {
      const next = await rpc.call("optimize_view");
      if (mine !== newest.current) return;
      setView(next);
      setError(null);
    } catch (cause) {
      if (mine === newest.current) setError(message(cause));
    }
  }, [rpc]);
  const busy = view?.busy != null;
  useEffect(() => {
    if (!shown) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    // Counted from the end of a read: a slow answer never stacks reads up.
    const loop = async () => {
      if (document.visibilityState === "visible") await read();
      if (!stopped) timer = setTimeout(() => void loop(), busy ? BUSY_POLL_MS : POLL_MS);
    };
    void loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [shown, busy, read]);
  return { view, error, read };
}

/** The bar is the whole of it: what is taken now, and paler what was or would be freed. */
function Tile({ title, now, was, total, format, upTo }: { title: string; now: number | null; was: number | null; total: number; format: (value: number) => string; upTo?: boolean }) {
  const part = (value: number | null) => `${value === null || total <= 0 ? 0 : Math.min(100, (value / total) * 100)}%`;
  const change = now === null || was === null || was <= 0 ? 0 : Math.round(((now - was) / was) * 100);
  return (
    <div className="min-w-0 rounded-xl bg-muted/50 px-3.5 py-3">
      <p className="truncate text-xs text-muted-foreground">{title}</p>
      <p className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
        <span className="text-xl font-semibold tabular-nums tracking-tight">{now === null ? "—" : format(now)}</span>
        <span className={cn("text-xs font-medium tabular-nums", change < 0 ? "text-emerald-600" : "text-muted-foreground", change === 0 && "invisible")}>
          {upTo && change < 0 ? "до " : ""}
          {change > 0 ? "+" : "−"}
          {Math.abs(change)} %
        </span>
      </p>
      <div aria-hidden className="relative mt-2 h-1.5 overflow-hidden rounded-full bg-foreground/10">
        <div className={cn("absolute inset-y-0 left-0 rounded-full bg-blue-500/30 transition-[width]", motion)} style={{ width: part(was) }} />
        <div className={cn("absolute inset-y-0 left-0 rounded-full bg-blue-500 transition-[width]", motion)} style={{ width: part(now) }} />
      </div>
    </div>
  );
}

function Tiles({ now, was, machine, upTo }: { now: Load; was: Load; machine: OptimizeView["machine"]; upTo: boolean }) {
  return (
    <div className="today-opt-tiles grid gap-2.5">
      <Tile title="Видеокарта без игры" now={now.gpu} was={was.gpu} total={100} format={(value) => `${digits(value, 0)} %`} upTo={upTo} />
      <Tile title="Быстрые ядра без игры" now={now.cpu} was={was.cpu} total={machine?.cores ?? 0} format={(value) => `${digits(value, 1)} яд.`} />
      <Tile title="Память без игры" now={now.mem} was={was.mem} total={machine?.memTotal ?? 0} format={formatBytes} />
    </div>
  );
}

function Choice({ item, mode, disabled, onChoose }: { item: OptimizeItem; mode: Mode; disabled: boolean; onChoose: (mode: Mode) => void }) {
  return (
    <div role="radiogroup" aria-label={item.title} className="inline-flex shrink-0 rounded-[9px] bg-muted p-0.5">
      {item.can.map((each) => {
        const chosen = each === mode;
        return (
          <button
            key={each}
            type="button"
            role="radio"
            aria-checked={chosen}
            disabled={disabled}
            onClick={() => onChoose(each)}
            className={cn(
              "min-h-7 rounded-[7px] px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              motion,
              !chosen && "text-muted-foreground hover:text-foreground",
              chosen && "bg-background shadow-[0_1px_3px_rgba(0,0,0,0.12),0_0_0_0.5px_rgba(0,0,0,0.04)]",
              chosen && (each === "stop" ? "text-orange-600" : each === "soft" ? "text-blue-600" : "text-foreground"),
            )}
          >
            {modeWord(item, each)}
          </button>
        );
      })}
    </div>
  );
}

function Group({ kind, items, modeOf, disabled, onChoose }: { kind: OptimizeItem["kind"]; items: OptimizeItem[]; modeOf: (item: OptimizeItem) => Mode; disabled: boolean; onChoose: (id: string, mode: Mode) => void }) {
  const [all, setAll] = useState(false);
  const row = (item: OptimizeItem) => {
    const about = note(item);
    return (
      <li key={item.id} className="today-opt-row grid items-center gap-x-4 gap-y-1 border-t border-border/50 py-2 first:border-t-0">
        <div className="min-w-0" style={{ paddingLeft: Math.min(item.depth, 3) * 18 }}>
          <p className="truncate text-sm font-medium" title={item.title}>
            {item.title}
          </p>
          {about === "" ? null : <p className="truncate text-xs text-muted-foreground" title={about}>{about}</p>}
        </div>
        <span className="today-opt-takes text-right text-xs tabular-nums text-muted-foreground">{takes(item)}</span>
        <Choice item={item} mode={modeOf(item)} disabled={disabled} onChoose={(mode) => onChoose(item.id, mode)} />
      </li>
    );
  };
  const more = items.slice(ROWS);
  return (
    <section aria-label={GROUPS[kind]}>
      <h4 className="mb-0.5 text-xs font-medium text-muted-foreground">{GROUPS[kind]}</h4>
      <ul>{items.slice(0, ROWS).map(row)}</ul>
      {more.length === 0 ? null : (
        <>
          <Fold open={all}>
            <ul className="border-t border-border/50">{more.map(row)}</ul>
          </Fold>
          <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="inline-flex min-h-8 items-center gap-1 rounded-md px-1.5 text-[13px] font-medium text-blue-600 hover:bg-accent/50">
            <Icon name="ChevronDown" className={cn("size-3.5 transition-transform", motion, all && "rotate-180")} />
            {all ? "Свернуть" : `Ещё ${more.length}`}
          </button>
        </>
      )}
    </section>
  );
}

/** Not while the user types: there ⌘Z belongs to the text. */
const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

export function OptimizePane({ shown, onBack }: { shown: boolean; onBack: () => void }) {
  useEffect(() => (shown ? coverHint() : undefined), [shown]);
  const rpc = useRpc<typeof rpcContract>();
  const { view, error, read } = useOptimize(shown);
  const [preset, setPreset] = useState<Preset | "none">("work");
  /** What the user chose by hand, over the preset. */
  const [own, setOwn] = useState<ReadonlyMap<string, Mode>>(() => new Map());
  const [adding, setAdding] = useState(false);
  const [starting, setStarting] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  /** The thing brought back last: ⌘Z lets it go again. */
  const returned = useRef<{ id: string; mode: Mode; working: boolean } | null>(null);

  const modeOf = useCallback((item: OptimizeItem): Mode => own.get(item.id) ?? (preset === "none" ? "keep" : item.presets[preset]), [own, preset]);
  const groups = useMemo(() => (view === null ? [] : groupItems(view.items, view.limit)), [view]);
  const working = starting || view?.busy != null;
  const on = view?.on ?? null;

  const act = async (work: () => Promise<unknown>) => {
    setStarting(true);
    setRefused(null);
    try {
      await work();
    } catch (cause) {
      setRefused(message(cause));
    }
    await read();
    setStarting(false);
  };
  const apply = () =>
    act(async () => {
      returned.current = null;
      await rpc.call("optimize_apply", { choices: view!.items.map((item) => ({ id: item.id, mode: modeOf(item), working: item.working, byHand: own.has(item.id) })), preset: null });
      setAdding(false);
      setOwn(new Map());
    });
  const undo = (row: { id: string; mode: Mode; held: boolean } | null) =>
    act(async () => {
      returned.current = row === null ? null : { id: row.id, mode: row.mode, working: row.held };
      await rpc.call("optimize_undo", { ids: row === null ? null : [row.id] });
    });

  const undoStep = useRef(() => {});
  undoStep.current = () => {
    if (working || on === null) return;
    const last = returned.current;
    if (last === null) return void undo(null);
    returned.current = null;
    void act(() => rpc.call("optimize_apply", { choices: [last], preset: null }));
  };
  const canUndo = shown && on !== null;
  useEffect(() => {
    if (!canUndo) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== "KeyZ" || event.shiftKey || event.altKey || !(event.metaKey || event.ctrlKey) || event.defaultPrevented || isTyping(event.target)) return;
      event.preventDefault();
      undoStep.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canUndo]);

  const load = view?.load ?? null;
  const gain = view === null || load === null ? null : freed(view.items, modeOf, load);
  const after = load === null || gain === null ? null : { cpu: load.cpu - gain.cpu, mem: load.mem - gain.mem, gpu: load.gpu === null ? null : load.gpu - (gain.gpu ?? 0) };
  const chosen = view?.items.filter((item) => modeOf(item) !== "keep").length ?? 0;
  const choosing = view !== null && (on === null || adding);

  return (
    <Section
      title="Оптимизация"
      note={view === null ? null : headline(view)}
      actions={
        <div className="today-opt-actions flex items-center gap-1">
          {choosing && view.items.length > 0 ? (
            <Segmented
              title="Сценарий"
              tabs={PRESETS.map((each) => each.title)}
              active={PRESETS.find((each) => each.id === preset)!.title}
              onChoose={(title) => {
                setPreset(PRESETS.find((each) => each.title === title)!.id);
                setOwn(new Map());
              }}
            />
          ) : null}
          <Button variant="ghost" size="sm" onClick={onBack}>
            <Icon name="Activity" className="size-4" />К процессам
          </Button>
        </div>
      }
    >
      {error === null ? null : <Problem>Не удалось прочитать, что занято: {error}</Problem>}
      {refused === null ? null : <Problem>Не вышло: {refused}</Problem>}
      {view?.problems.map((problem) => <Problem key={problem}>{problem}</Problem>)}
      {view === null && error === null ? <Placeholder>Смотрю, что можно отпустить…</Placeholder> : null}

      {on === null ? null : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-emerald-500/10 px-4 py-3">
            <div className="min-w-0 flex-1 basis-48">
              <p className="text-sm font-semibold">{view!.busy === "undo" ? "Возвращаю…" : view!.busy === "apply" ? "Освобождаю…" : `Режим игры с ${clock.format(on.since)}`}</p>
              <p className="text-xs text-muted-foreground">Изменено: {on.rows.length}. Список переживёт перезагрузку.</p>
            </div>
            <Button size="sm" disabled={working} onClick={() => void undo(null)}>
              Вернуть всё <kbd className="ml-1 font-sans text-xs opacity-70">⌘Z</kbd>
            </Button>
          </div>
          {load === null || on.before === null || adding ? null : <Tiles now={load} was={on.before} machine={view!.machine} upTo={false} />}
          <ul aria-label="Что изменено">
            {on.rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-x-4 border-t border-border/50 py-2 first:border-t-0">
                <div className="min-w-0 flex-1 basis-40">
                  <p className="truncate text-sm font-medium" title={row.title}>
                    {row.kind === "stand" ? `Стенд ${row.title}` : row.title}
                  </p>
                  {row.error === null ? null : <p className="text-xs text-destructive">{row.error}</p>}
                </div>
                <span className="text-xs text-muted-foreground">{doneWord(row)}</span>
                <Button variant="ghost" size="sm" disabled={working} aria-label={`Вернуть: ${row.title}`} onClick={() => void undo(row)}>
                  Вернуть
                </Button>
              </li>
            ))}
          </ul>
          {view!.items.length === 0 ? null : (
            <Button variant="ghost" size="sm" className="self-start" aria-expanded={adding} onClick={() => setAdding(!adding)}>
              <Icon name="ChevronDown" className={cn("size-4 transition-transform", motion, adding && "rotate-180")} />
              Отпустить ещё
            </Button>
          )}
        </div>
      )}

      {choosing && view.items.length > 0 ? (
        <>
          {load === null || after === null ? null : <Tiles now={after} was={load} machine={view.machine} upTo={view.items.some((item) => item.kind === "window" && modeOf(item) !== "keep")} />}
          <div className="flex flex-col gap-4">
            {groups.map((group) => (
              <Group key={group.kind} {...group} modeOf={modeOf} disabled={working} onChoose={(id, mode) => setOwn((now) => new Map(now).set(id, mode))} />
            ))}
          </div>
          <div className="today-opt-foot sticky bottom-0 -mx-1 flex flex-wrap items-center justify-between gap-3 bg-card px-1 pb-1 pt-3">
            <p className="text-xs text-muted-foreground">Всё можно вернуть одной кнопкой. «Тише» — экономные ядра: работа идёт, но медленнее.</p>
            <Button disabled={working || chosen === 0} onClick={() => void apply()}>
              {working ? "Освобождаю…" : `Оптимизировать · ${chosen}`}
            </Button>
          </div>
        </>
      ) : null}
      {view !== null && view.items.length === 0 && on === null ? <Placeholder>Отпускать нечего: ни тредов, ни стендов, ни программ.</Placeholder> : null}
    </Section>
  );
}
