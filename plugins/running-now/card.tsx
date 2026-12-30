// The card over the footer button: what waits for the user and what works now, with a pause on every row and one for everything.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { experimental_useSidebarThreads, useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { AnimatedHeight } from "./motion";
import { CHANGED, type Overview, type rpcContract } from "./schema";
import { useAsking } from "./asking";
import { isAtWork, isWaiting } from "./at-work";

type GameMode = { since: number; changes: number; busy: boolean };

const POLL_MS = 3_000;
type Thread = Overview["threads"][number];
type RowJob = Thread["jobs"][number];
interface Asked {
  wanted: "paused" | "resuming";
}

const clock = (at: number) => new Date(at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
/** «в 20:05» today, «26 дек., 00:00» on another day. */
export function when(at: number, now = Date.now()): string {
  const day = (time: number) => new Date(time).toDateString();
  return day(at) === day(now) ? `в ${clock(at)}` : `${new Date(at).toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}, ${clock(at)}`;
}
/** How long since: whole minutes, then hours, then days. */
export function lasted(since: number, now = Date.now()): string {
  const minutes = Math.floor((now - since) / 60_000);
  return minutes < 1 ? "сейчас" : minutes < 60 ? `${minutes} мин` : minutes < 24 * 60 ? `${Math.floor(minutes / 60)} ч` : `${Math.floor(minutes / 60 / 24)} д`;
}
const load = (cpu: number) => (cpu < 1 ? "" : `${Math.round(cpu)}%`);
const cores = (cpu: number) => (cpu / 100).toLocaleString("ru-RU", { maximumFractionDigits: 1 });
const ids = (threads: { id: string }[]) => threads.map((thread) => thread.id).sort().join();
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function plural(count: number, one: string, few: string, many: string): string {
  const tens = count % 100;
  const units = count % 10;
  return `${count} ${tens > 10 && tens < 20 ? many : units === 1 ? one : units > 1 && units < 5 ? few : many}`;
}

const Chevron = () => (
  <svg viewBox="0 0 12 12" aria-hidden>
    <path d="M4.5 2.5 8 6l-3.5 3.5" />
  </svg>
);
const Cross = () => (
  <svg viewBox="0 0 12 12" aria-hidden>
    <path d="m3 3 6 6M9 3 3 9" />
  </svg>
);

function JobLine({ job, title, onEnd }: { job: RowJob; title?: string; onEnd: () => Promise<void> }) {
  const [ending, setEnding] = useState(false);
  return (
    <li data-job="" data-busy={job.busy || undefined}>
      <span title={title === undefined ? job.name : `${job.name} · ${title}`}>
        {job.name}
        {job.count > 1 ? <small> ×{job.count}</small> : null}
        {job.app ? <small> · приложение</small> : null}
        {title === undefined ? null : <small> · {title}</small>}
      </span>
      <output>{load(job.cpu)}</output>
      <button
        type="button"
        aria-label={`Завершить ${job.name}`}
        title="Завершить процесс"
        disabled={ending}
        onClick={() => {
          setEnding(true);
          void onEnd().finally(() => setEnding(false));
        }}
      >
        <Cross />
      </button>
    </li>
  );
}

/** The dot the sidebar shows on a thread that waits. */
const Dot = () => (
  <svg viewBox="0 0 12 12" data-solid="" aria-hidden>
    <circle cx="6" cy="6" r="3.5" />
  </svg>
);
const Play = ({ hollow = false }: { hollow?: boolean }) => (
  <svg viewBox="0 0 12 12" data-solid={hollow ? undefined : ""} aria-hidden>
    <path d="M3.5 2.4v7.2a.6.6 0 0 0 .9.5l5.6-3.6a.6.6 0 0 0 0-1L4.4 1.9a.6.6 0 0 0-.9.5Z" />
  </svg>
);
const Bars = () => (
  <svg viewBox="0 0 12 12" data-solid="" aria-hidden>
    <rect x="2.75" y="2" width="2" height="8" rx=".6" />
    <rect x="7.25" y="2" width="2" height="8" rx=".6" />
  </svg>
);

/** Shows whether it plays, is ready to (hollow), waits for the user or is on pause; under the mouse, what a click does. */
function Toggle({ look, name, disabled, onToggle }: { look: "plays" | "ready" | "asks" | "paused"; name: string; disabled: boolean; onToggle: () => void }) {
  const held = look === "paused";
  const action = held ? "Продолжить" : "Поставить на паузу";
  return (
    <button type="button" data-toggle="" aria-label={`${action}: ${name}`} title={action} disabled={disabled} onClick={onToggle}>
      <span>{held ? <Bars /> : look === "asks" ? <Dot /> : <Play hollow={look === "ready"} />}</span>
      <span>{held ? <Play /> : <Bars />}</span>
    </button>
  );
}

function Fold({ label, open, onToggle, children }: { label: ReactNode; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section>
      <button type="button" data-fold="" aria-expanded={open} onClick={onToggle}>
        {label}
        <Chevron />
      </button>
      <AnimatedHeight collapsed={!open}>{children}</AnimatedHeight>
    </section>
  );
}

export function RunningCard() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [view, setView] = useState<Overview | null>(null);
  const [mode, setMode] = useState<GameMode | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  /** Null until the user folds or unfolds it: one that needs the user opens it by itself. */
  const [timetable, setTimetable] = useState<boolean | null>(null);
  /** What was clicked and is not done yet: the row shows it at once and takes no second click. */
  const [asked, setAsked] = useState<ReadonlyMap<string, Asked>>(new Map());
  const [stopping, setStopping] = useState(false);
  const reading = useRef<{ again: boolean; done: Promise<void> } | null>(null);
  // What the sidebar already knows, joined to compare it: a thread that starts or ends shows at once.
  const { threads: listed } = experimental_useSidebarThreads();
  const asking = useAsking(listed);
  const atWork = ids(listed.filter(isAtWork));
  const waits = ids(listed.filter((thread) => isWaiting(thread, asking)));
  const sidebar = useRef({ atWork, waits });
  sidebar.current = { atWork, waits };

  /** Ends when the card shows what is so after this call, also when a look was already under way. */
  const read = useCallback((): Promise<void> => {
    if (reading.current !== null) {
      reading.current.again = true;
      return reading.current.done;
    }
    const mine = { again: true, done: Promise.resolve() };
    reading.current = mine;
    const look = async () => {
      while (mine.again) {
        mine.again = false;
        try {
          const [working, waiting] = [sidebar.current.atWork, sidebar.current.waits].map((each) => (each === "" ? [] : each.split(",").slice(0, 500)));
          // The list works without the game mode: a failed look at it keeps what was known.
          const [overview, relief] = await Promise.all([rpc.call("overview", { working, waiting }), rpc.call("relief_state").catch(() => null)]);
          setView(overview);
          if (relief !== null) setMode(relief.on === null ? null : { since: relief.on.since, changes: relief.on.changes, busy: relief.busy });
          setFailed(null);
        } catch (error) {
          setFailed(reason(error));
        }
      }
      reading.current = null;
    };
    mine.done = look();
    return mine.done;
  }, [rpc]);

  useEffect(() => void read(), [read, atWork, waits]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void read();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [read]);
  useRealtime(CHANGED, () => void read());

  const flip = (id: string) =>
    setOpen((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const act = async (what: string, action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      toast.error(`${what}: ${reason(error)}`);
    }
    await read();
  };
  const toggle = (id: string, name: string, wanted: Asked["wanted"], action: () => Promise<unknown>) => {
    const mine: Asked = { wanted };
    setAsked((now) => new Map(now).set(id, mine));
    void act(name, action).finally(() =>
      setAsked((now) => {
        // A later click on the same row has its own answer to wait for.
        if (now.get(id) !== mine) return now;
        const next = new Map(now);
        next.delete(id);
        return next;
      }),
    );
  };
  const pause = async (threadIds: string[], scheduleIds: string[], everything: boolean) => {
    const { failed: stuck } = await rpc.call("pause", { threadIds, scheduleIds, everything });
    if (stuck.length > 0) toast.error(`Не остановились: ${stuck.join(", ")}`);
  };

  // One box for every state of the card, so the first list grows out of the waiting line.
  return (
    <div data-running-now="">
      <AnimatedHeight>{view === null ? <p role="status">{failed === null ? "Смотрю, что работает…" : `Не удалось прочитать: ${failed}`}</p> : content(view)}</AnimatedHeight>
    </div>
  );

  function content(view: Overview) {
    // A stop can take seconds; once the server holds the thread, the row is free again.
    const shown = <T extends Thread>(thread: T) => {
      const wanted = asked.get(thread.id)?.wanted;
      const pending = wanted !== undefined && wanted !== thread.state;
      return { ...thread, asked: pending, state: pending ? wanted : thread.state };
    };
    const waiting = view.waiting.map(shown);
    const threads = view.threads.map(shown);
    const working = threads.filter((thread) => thread.state === "running" || thread.state === "background").length;
    const isHeld = (thread: Pick<Thread, "state">) => thread.state === "paused" || thread.state === "resuming";
    const paused = threads.filter(isHeld).length;
    // One that ended on a form has nothing to stop; the server finds the busy processes by itself.
    const active = [...waiting.filter((thread) => thread.stoppable), ...threads].filter((thread) => !isHeld(thread));
    const needsUser = view.pausedSchedules.some((row) => row.missed || row.error !== null);
    const timed = view.schedules.length + view.pausedSchedules.length;

    const end = (threadId: string, job: RowJob) =>
      act("Завершить процесс", async () => {
        const { ended } = await rpc.call("endProcess", { threadId, pid: job.pid, startedAt: job.startedAt });
        if (!ended) toast.info(`${job.name}: процесса уже нет`);
      });
    const stopAll = async () => {
      setStopping(true);
      await act("Пауза", () => pause(active.map((thread) => thread.id), view.schedules.map((row) => row.id), true));
      setStopping(false);
    };
    const schedule = (id: string, action: "resume" | "run" | "forget") => rpc.call("schedule", { id, action });
    const line = (thread: Thread & { asked: boolean }, stoppable = true) => {
      const unfolded = open.has(thread.id);
      const paused = isHeld(thread);
      return (
        <li key={thread.id} style={{ paddingLeft: Math.min(thread.depth, 3) * 14 }}>
          <div data-row="" data-state={thread.state}>
            {stoppable ? (
              <Toggle
                look={paused ? "paused" : thread.state === "waiting" ? "asks" : "plays"}
                name={thread.title}
                disabled={thread.asked || thread.state === "resuming"}
                onToggle={() =>
                  paused
                    ? toggle(thread.id, "Продолжить", "resuming", () => rpc.call("resume", { threadIds: [thread.id] }))
                    : toggle(thread.id, "Пауза", "paused", () => pause([thread.id], [], false))
                }
              />
            ) : (
              <i>
                <Dot />
              </i>
            )}
            <button type="button" data-title="" title={thread.title} onClick={() => navigate.toThread(thread.id)}>
              {thread.title}
            </button>
            {thread.jobs.length === 0 ? null : (
              <button type="button" data-unfold="" aria-expanded={unfolded} aria-label={`Процессы: ${thread.title}`} title="Процессы треда" onClick={() => flip(thread.id)}>
                <Chevron />
              </button>
            )}
            <output title="Сколько ядра занимают тред и его процессы">{load(thread.cpu)}</output>
            <time title={hint(thread)}>{told(thread)}</time>
          </div>
          {thread.error === null ? null : <small role="alert">{thread.error}</small>}
          <AnimatedHeight collapsed={!unfolded}>
            <ul data-jobs="">
              {thread.jobs.map((job) => (
                <JobLine key={`${job.pid}@${job.startedAt}`} job={job} onEnd={() => end(thread.id, job)} />
              ))}
            </ul>
          </AnimatedHeight>
        </li>
      );
    };

    return (
      <>
        {mode === null ? null : (
          <section data-game="">
            <header>
              <h3>Режим игры с {clock(mode.since)}</h3>
              <button type="button" data-main="" disabled={mode.busy} onClick={() => void act("Вернуть всё", () => rpc.call("relief_undo", { ids: null }))}>
                {mode.busy ? "Минуту…" : "Вернуть всё"}
              </button>
            </header>
            <p>Изменено: {mode.changes}. Подробности в «Системе» на дашборде.</p>
          </section>
        )}
        {waiting.length === 0 ? null : (
          <section data-waiting="">
            <header>
              <h3 title="Чаты, которые задали вопрос, просят разрешения или закончили формой">Ждут вас: {waiting.length}</h3>
            </header>
            <ul data-list="">{waiting.map((thread) => line(thread, thread.stoppable))}</ul>
          </section>
        )}
        <section>
          <header>
            <h3 title={view.processes ? `Треды и их процессы занимают ${cores(view.cpu)} из ${plural(view.cores, "ядра", "ядер", "ядер")}` : undefined}>
              {view.quietSince !== null ? `Пауза с ${clock(view.quietSince)}` : working > 0 ? `Сейчас работает: ${working}` : paused > 0 ? `На паузе: ${paused}` : "Всё тихо"}
            </h3>
            {/* The pause is on before the stops are over: the button stays shut, or a second click would undo the first. */}
            {view.quietSince !== null && !stopping ? (
              <button type="button" data-small="" onClick={() => void act("Продолжить", () => rpc.call("resume", { threadIds: null }))}>
                Продолжить всё
              </button>
            ) : (
              <button type="button" data-small="" disabled={stopping} title="Остановить треды и автозапуски, завершить процессы, которые грузят процессор" onClick={() => void stopAll()}>
                {stopping ? "Останавливаю…" : "Всё на паузу"}
              </button>
            )}
          </header>
          {view.quietSince === null ? null : <p title="Тред, которому вы напишете сами, работает">Автозапуски и сообщения агентов ждут.</p>}
          <ul data-list="">
            {threads.map((thread) => line(thread))}
          </ul>
        </section>

        {timed === 0 ? null : (
          <Fold
            label={`По расписанию: ${timed}${view.pausedSchedules.length === 0 ? "" : ` · на паузе ${view.pausedSchedules.length}`}`}
            open={timetable ?? needsUser}
            onToggle={() => setTimetable(!(timetable ?? needsUser))}
          >
            <ul data-list="">
              {view.pausedSchedules.map((row) => {
                const busy = asked.has(row.id);
                return (
                  <li key={row.id}>
                    <div data-row="" data-state="paused">
                      {row.missed ? <i /> : <Toggle look="paused" name={row.name} disabled={busy} onToggle={() => toggle(row.id, row.name, "resuming", () => schedule(row.id, "resume"))} />}
                      <span data-title="" title={row.name}>
                        {row.name}
                      </span>
                      {row.missed ? (
                        <>
                          <button type="button" data-small="" disabled={busy || view.quietSince !== null} title={view.quietSince !== null ? "Сначала снимите общую паузу" : "Выполнить один раз, прямо сейчас"} onClick={() => toggle(row.id, row.name, "resuming", () => schedule(row.id, "run"))}>
                            Запустить
                          </button>
                          <button type="button" data-icon="" aria-label={`Убрать из списка: ${row.name}`} title="Убрать из списка, не запуская" disabled={busy} onClick={() => toggle(row.id, row.name, "resuming", () => schedule(row.id, "forget"))}>
                            <Cross />
                          </button>
                        </>
                      ) : (
                        <time title={row.runAt === null ? "Повторяется по расписанию" : `Запуск ${when(row.runAt)}`}>на паузе</time>
                      )}
                    </div>
                    {row.missed ? <small>Пропущен запуск {when(row.runAt!)}</small> : null}
                    {row.error === null ? null : <small role="alert">{row.error}</small>}
                  </li>
                );
              })}
              {view.schedules.map((row) => (
                <li key={row.id}>
                  <div data-row="" data-state="timed">
                    <Toggle look="ready" name={row.name} disabled={asked.has(row.id)} onToggle={() => toggle(row.id, row.name, "paused", () => pause([], [row.id], false))} />
                    <span data-title="" title={row.name}>
                      {row.name}
                    </span>
                    {row.nextRunAt === null ? null : <time>{when(row.nextRunAt)}</time>}
                  </div>
                </li>
              ))}
            </ul>
          </Fold>
        )}

        {view.idle.length === 0 ? null : (
          <Fold label={`Остальные процессы тредов: ${view.idle.length}`} open={open.has("idle")} onToggle={() => flip("idle")}>
            <ul data-jobs="" data-list="">
              {view.idle.map(({ id, title, job }) => (
                <JobLine key={`${job.pid}@${job.startedAt}`} job={job} title={title} onEnd={() => end(id, job)} />
              ))}
            </ul>
          </Fold>
        )}
        {view.schedulesProblem === null ? null : <p role="alert">Расписания не прочитались, пауза их не тронет: {view.schedulesProblem}</p>}
        {view.problem === null && failed === null ? null : <p role="alert">Процессы не прочитались: {view.problem ?? failed}</p>}
      </>
    );
  }
}

/** The last column: how long it works or waits, or why it does neither. */
function told({ state, since }: Pick<Thread, "state" | "since">): string {
  if (state === "running") return since === null ? "" : lasted(since);
  if (state === "waiting") return since === null ? "ждёт вас" : lasted(since);
  return { background: "фон", paused: "на паузе", resuming: "в очереди" }[state];
}
function hint({ state, since }: Pick<Thread, "state" | "since">): string | undefined {
  if (state === "background") return "Ход закончен, фоновая работа треда ещё идёт";
  if (state === "waiting") return since === null ? "Тред задал вопрос или просит разрешения" : `Ждёт ответа: спросил ${when(since)}`;
  if (state === "resuming") return "Треды продолжают по одному";
  return since === null ? undefined : `${state === "running" ? "Работает" : "На паузе"} с ${clock(since)}`;
}
