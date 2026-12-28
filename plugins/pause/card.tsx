// The card over the footer button: what works now, what to pause, and what is on pause.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { AnimatedHeight } from "./motion";
import { CHANGED, type Overview, type rpcContract } from "./schema";

type GameMode = { since: number; changes: number; busy: boolean };

const POLL_MS = 3_000;
type Thread = Overview["threads"][number];
type RowJob = Thread["jobs"][number];

const clock = (at: number) => new Date(at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
/** «в 20:05» today, «26 дек., 00:00» on another day. */
export function when(at: number, now = Date.now()): string {
  const day = (time: number) => new Date(time).toDateString();
  return day(at) === day(now) ? `в ${clock(at)}` : `${new Date(at).toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}, ${clock(at)}`;
}
const load = (cpu: number) => (cpu < 1 ? "" : `${Math.round(cpu)}%`);
const cores = (cpu: number) => (cpu / 100).toLocaleString("ru-RU", { maximumFractionDigits: 1 });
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
const Clock = () => (
  <svg viewBox="0 0 12 12" aria-hidden>
    <circle cx="6" cy="6" r="4.5" />
    <path d="M6 3.5V6l1.75 1" />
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

function PausedSchedule({ row, everything, onAct }: { row: Overview["pausedSchedules"][number]; everything: boolean; onAct: (action: "resume" | "run" | "forget") => Promise<void> }) {
  const [acting, setActing] = useState(false);
  const start = (action: "resume" | "run" | "forget") => {
    setActing(true);
    void onAct(action).finally(() => setActing(false));
  };
  return (
    <li data-row="" data-schedule="">
      <Clock />
      <span data-title="" title={row.name}>
        {row.name}
      </span>
      {row.missed ? (
        <>
          <button type="button" data-small="" disabled={acting || everything} title={everything ? "Сначала снимите общую паузу" : "Выполнить один раз, прямо сейчас"} onClick={() => start("run")}>
            Запустить
          </button>
          <button type="button" data-icon="" aria-label={`Убрать из списка: ${row.name}`} title="Убрать из списка, не запуская" disabled={acting} onClick={() => start("forget")}>
            <Cross />
          </button>
        </>
      ) : (
        <button type="button" data-small="" disabled={acting} onClick={() => start("resume")}>
          Продолжить
        </button>
      )}
      <small>{row.missed ? `Пропущен запуск ${when(row.runAt!)}` : row.runAt === null ? "Повторяется по расписанию" : `Запуск ${when(row.runAt)}`}</small>
      {row.error === null ? null : <small role="alert">{row.error}</small>}
    </li>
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

export function PauseCard() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [view, setView] = useState<Overview | null>(null);
  const [mode, setMode] = useState<GameMode | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** Everything is ticked until the user takes a tick off, new threads too. */
  const [spared, setSpared] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [pausing, setPausing] = useState(false);
  const reading = useRef<{ again: boolean } | null>(null);

  const read = useCallback(async () => {
    if (reading.current !== null) {
      reading.current.again = true;
      return;
    }
    const mine = { again: false };
    reading.current = mine;
    try {
      // The list works without the game mode: a failed look at it keeps what was known.
      const [overview, relief] = await Promise.all([rpc.call("overview"), rpc.call("relief_state").catch(() => null)]);
      setView(overview);
      if (relief !== null) setMode(relief.on === null ? null : { since: relief.on.since, changes: relief.on.changes, busy: relief.busy });
      setFailed(null);
    } catch (error) {
      setFailed(reason(error));
    } finally {
      reading.current = null;
      if (mine.again) void read();
    }
  }, [rpc]);

  useEffect(() => {
    void read();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void read();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [read]);
  useRealtime(CHANGED, () => void read());

  const flip = (set: ReadonlySet<string>, id: string) => {
    const next = new Set(set);
    if (!next.delete(id)) next.add(id);
    return next;
  };
  const act = async (what: string, action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      toast.error(`${what}: ${reason(error)}`);
    }
    await read();
  };

  // One box for every state of the card, so the first list grows out of the waiting line.
  return (
    <div data-bb-pause="">
      <AnimatedHeight>{view === null ? <p role="status">{failed === null ? "Смотрю, что работает…" : `Не удалось прочитать: ${failed}`}</p> : content(view)}</AnimatedHeight>
    </div>
  );

  function content(view: Overview) {
    const chosen = view.threads.filter((thread) => !spared.has(thread.id));
    const timed = view.schedules.filter((schedule) => !spared.has(schedule.id));
    const listed = view.threads.length + view.schedules.length;
    const ticked = chosen.length + timed.length;
    const everything = ticked === listed;
    const resuming = view.paused.some((row) => row.resuming);
    const onPause = view.quietSince !== null || view.paused.length > 0 || view.pausedSchedules.length > 0;
    // A missed one waits for its own button, so alone it gives «Продолжить всё» nothing to do.
    const resumable = view.quietSince !== null || view.paused.length > 0 || view.pausedSchedules.some((row) => !row.missed);

    const pause = () =>
      act("Пауза", async () => {
        setPausing(true);
        try {
          const { failed: stuck } = await rpc.call("pause", { threadIds: chosen.map((thread) => thread.id), scheduleIds: timed.map((schedule) => schedule.id), everything: everything && view.quietSince === null });
          if (stuck.length > 0) toast.error(`Не остановились: ${stuck.join(", ")}`);
        } finally {
          setPausing(false);
        }
      });
    const resume = (threadIds: string[] | null) => act("Продолжить", () => rpc.call("resume", { threadIds }));
    const end = (threadId: string, job: RowJob) =>
      act("Завершить процесс", async () => {
        const { ended } = await rpc.call("endProcess", { threadId, pid: job.pid, startedAt: job.startedAt });
        if (!ended) toast.info(`${job.name}: процесса уже нет`);
      });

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
        {onPause ? (
          <section data-paused="">
            <header>
              <h3>{view.quietSince === null ? "На паузе" : `Пауза с ${clock(view.quietSince)}`}</h3>
              {resumable ? (
                <button type="button" data-main="" disabled={resuming && view.quietSince === null} onClick={() => void resume(null)}>
                  {resuming && view.quietSince === null ? "Продолжают…" : "Продолжить всё"}
                </button>
              ) : null}
            </header>
            {view.quietSince === null && view.paused.length === 0 ? null : (
              <p>
                {view.quietSince === null
                  ? "Сообщения от агентов этим тредам ждут в очереди."
                  : "Автозапуски и сообщения агентов ждут в очереди. Тред, которому вы напишете сами, работает."}
              </p>
            )}
            <ul data-list="">
              {view.pausedSchedules.map((row) => (
                <PausedSchedule key={row.id} row={row} everything={view.quietSince !== null} onAct={(action) => act(row.name, () => rpc.call("schedule", { id: row.id, action }))} />
              ))}
              {view.paused.map((row) => (
                <li key={row.id} data-row="">
                  <button type="button" data-title="" title={row.title} onClick={() => navigate.toThread(row.id)}>
                    {row.title}
                  </button>
                  <button type="button" data-small="" disabled={row.resuming} onClick={() => void resume([row.id])}>
                    {row.resuming ? "в очереди" : "Продолжить"}
                  </button>
                  {row.error === null ? null : <small role="alert">{row.error}</small>}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {view.quietSince !== null && listed === 0 ? null : (
          <section>
            <header>
              <h3>{view.threads.length === 0 ? "Всё тихо" : "Работает сейчас"}</h3>
              {view.processes ? (
                <output title="Сколько ядер занимают треды и их процессы">
                  {cores(view.cpu)} из {plural(view.cores, "ядра", "ядер", "ядер")}
                </output>
              ) : null}
            </header>
            <ul data-list="">
              {view.threads.map((thread) => {
                const unfolded = open.has(thread.id);
                return (
                  <li key={thread.id} style={{ paddingLeft: Math.min(thread.depth, 3) * 14 }}>
                    <div data-row="" data-off={spared.has(thread.id) || undefined}>
                      <label title={thread.title}>
                        <input type="checkbox" checked={!spared.has(thread.id)} onChange={() => setSpared((now) => flip(now, thread.id))} />
                        <span>{thread.title}</span>
                      </label>
                      <output>{load(thread.cpu)}</output>
                      {thread.jobs.length === 0 ? (
                        <i />
                      ) : (
                        <button type="button" data-unfold="" aria-expanded={unfolded} aria-label={`Процессы: ${thread.title}`} onClick={() => setOpen((now) => flip(now, thread.id))}>
                          <Chevron />
                        </button>
                      )}
                    </div>
                    {thread.running ? null : <small>Тред не работает, а его процессы — да</small>}
                    <AnimatedHeight collapsed={!unfolded}>
                      <ul data-jobs="">
                        {thread.jobs.map((job) => (
                          <JobLine key={`${job.pid}@${job.startedAt}`} job={job} onEnd={() => end(thread.id, job)} />
                        ))}
                      </ul>
                    </AnimatedHeight>
                  </li>
                );
              })}
            </ul>
            {view.schedules.length === 0 ? null : (
              <>
                <h4>По расписанию</h4>
                <ul data-list="">
                  {view.schedules.map((schedule) => (
                    <li key={schedule.id} data-row="" data-off={spared.has(schedule.id) || undefined}>
                      <label title={schedule.name}>
                        <input type="checkbox" checked={!spared.has(schedule.id)} onChange={() => setSpared((now) => flip(now, schedule.id))} />
                        <span>{schedule.name}</span>
                      </label>
                      {schedule.nextRunAt === null ? null : <output>{when(schedule.nextRunAt)}</output>}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <button type="button" data-main="" data-wide="" disabled={pausing || (listed > 0 && ticked === 0)} onClick={() => void pause()}>
              {pausing ? "Останавливаю…" : everything && view.quietSince === null ? "Поставить всё на паузу" : `Поставить на паузу: ${ticked}`}
            </button>
          </section>
        )}

        {view.idle.length === 0 ? null : (
          <Fold label={`Остальные процессы тредов: ${view.idle.length}`} open={open.has("idle")} onToggle={() => setOpen((now) => flip(now, "idle"))}>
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
