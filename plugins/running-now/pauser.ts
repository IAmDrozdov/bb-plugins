// Pausing and resuming: the order things stop in, the processes ended after them, and one thread back at a time.
import type { Job, JobRef, Scan } from "./host-contract";
import { judge, type Ask, type Verdict } from "./hold";
import type { PausedRow, Store } from "./store";

export interface ThreadFacts {
  id: string;
  title: string;
  parentId: string | null;
}

export interface PauserDeps {
  store: Store;
  /** Ids of the threads that work now. */
  running: () => Promise<string[]>;
  /** Which of these have background agents or commands at work after their turn. */
  background: (threadIds: string[]) => Promise<string[]>;
  /** Which of these ended their turn on a form for the user. */
  asking: (threadIds: string[]) => Promise<string[]>;
  /** Null for a thread this bb does not have. */
  thread: (threadId: string) => Promise<ThreadFacts | null>;
  stop: (threadId: string) => Promise<void>;
  /** Sends the thread on with this message. */
  goOn: (threadId: string, text: string) => Promise<void>;
  /** Asks bb to send again what waited for the pause to end. */
  recheck: () => Promise<void>;
  scan: () => Promise<Scan>;
  end: (jobs: JobRef[]) => Promise<{ threadId: string; name: string }[]>;
  /** From this many percent of a core a process counts as busy. */
  busyCpu: () => Promise<number>;
  resumeGapMs: () => Promise<number>;
  changed: () => void;
  warn: (message: string) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** Work started by the end of a session (a hook, for example) shows up only after the stop: look again for a while. */
const SWEEPS_MS = [1_500, 3_000, 5_000, 8_000, 12_000];
/** An agent that does not answer a stop holds up neither its parents nor the rest. */
const STOP_WAIT_MS = 10_000;
/** A turn that starts this soon after the pause was already on its way; a later one is the user's «Send now». */
const LATE_START_MS = 20_000;
const SEND_NOW_MS = 1_000;

const clock = (at: number) => new Date(at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function resumeText(row: PausedRow, withChildren: boolean): string {
  // Names of processes come from the machine: only plain ones go into a prompt.
  const ended = [...new Set(row.ended)].filter((name) => /^[\w.+-]{1,64}$/.test(name));
  return [
    `Пользователь поставил этот тред на паузу в ${clock(row.pausedAt)} и теперь снял с неё. Прерванный ход — не ошибка и не отказ: продолжай с того места, где остановился.`,
    "Фоновые команды этого треда могли остановиться вместе с ним. Проверь, что ещё работает и какие результаты уже есть, и запусти заново только то, что ещё нужно.",
    ...(ended.length > 0 ? [`Завершённые процессы: ${ended.join(", ")}.`] : []),
    ...(withChildren ? ["Дочерние треды, которые стояли на паузе, продолжают сами: не буди их и не запускай заново."] : []),
  ].join("\n");
}

/** A pause ends these itself. */
export const isLeftBusy = (job: Pick<Job, "kind" | "cpu">, busyCpu: number) => job.kind === "job" && job.cpu >= busyCpu;
/** An agent that spins in a thread bb takes for idle: a stop of the thread ends it. */
export const isSpinning = (job: Pick<Job, "kind" | "cpu">, busyCpu: number) => job.kind === "agent" && job.cpu >= busyCpu;

/** Children before parents; `up` finds a parent. */
function byDepth<T extends { id: string }>(items: T[], up: (id: string) => string | null): T[][] {
  const levels = new Map<number, T[]>();
  for (const item of items) {
    let depth = 0;
    for (let at = up(item.id); at !== null && depth < 50; at = up(at)) depth += 1;
    levels.set(depth, [...(levels.get(depth) ?? []), item]);
  }
  return [...levels].sort(([a], [b]) => b - a).map(([, level]) => level);
}

export function createPauser(deps: PauserDeps) {
  const { store } = deps;
  let draining: Promise<void> | null = null;
  let disposed = false;
  /** Paused threads with a message that was told to wait: one that goes out anyway is the user's «Send now». */
  const waited = new Set<string>();
  const isPaused = (threadId: string) => store.get(threadId)?.state === "paused";
  /** The user wants this thread now: its pause is over, whatever else stays on pause. */
  function letGo(threadId: string) {
    waited.delete(threadId);
    store.remove(threadId);
    store.release(threadId);
    deps.changed();
  }

  async function sweep(ids: string[]) {
    for (const wait of SWEEPS_MS) {
      await deps.sleep(wait);
      if (disposed) return;
      if (!ids.some(isPaused)) return;
      try {
        const [scan, busy] = await Promise.all([deps.scan(), deps.busyCpu()]);
        // Asked after the scan: a thread that went on meanwhile keeps what it has just started.
        const jobs = scan.jobs.filter((job) => isLeftBusy(job, busy) && ids.includes(job.threadId) && isPaused(job.threadId));
        if (jobs.length === 0) continue;
        for (const { threadId, name } of await deps.end(jobs)) {
          const row = store.get(threadId);
          if (row !== undefined) store.save({ ...row, ended: [...row.ended, name].slice(-50) });
        }
        deps.changed();
      } catch (error) {
        // A machine under load may fail one look: the next one can still do the work.
        deps.warn(`looking for left processes failed: ${message(error)}`);
      }
    }
  }

  async function drain() {
    // Children go first; their parents are told not to wake them again.
    const resumedParents = new Set<string>();
    for (;;) {
      if (disposed) return;
      const waiting = store.rows().filter((row) => row.state === "resuming");
      const parents = new Map(store.rows().map((row) => [row.threadId, row.parentId]));
      const row = byDepth(waiting.map((each) => ({ id: each.threadId, row: each })), (id) => parents.get(id) ?? null)[0]?.[0]?.row;
      if (row === undefined) return;
      // The pause ends before the message goes out, or the message would wait for itself.
      store.remove(row.threadId);
      store.release(row.threadId);
      if (row.parentId !== null) resumedParents.add(row.parentId);
      try {
        if (row.wasRunning) await deps.goOn(row.threadId, resumeText(row, resumedParents.has(row.threadId)));
        await deps.recheck();
      } catch (error) {
        deps.warn(`could not resume ${row.threadId}: ${message(error)}`);
        store.save({ ...row, state: "paused", error: message(error).slice(0, 300) });
      }
      deps.changed();
      if (row.wasRunning && store.rows().some((each) => each.state === "resuming")) await deps.sleep(await deps.resumeGapMs());
    }
  }
  function startDrain() {
    draining ??= drain()
      .catch((error: unknown) => deps.warn(`resuming stopped: ${message(error)}`))
      .finally(() => {
        draining = null;
        // A row can be marked between the last look and here.
        if (!disposed && store.rows().some((row) => row.state === "resuming")) startDrain();
      });
    return draining;
  }

  return {
    /** Pauses the given threads, or with `everything` also every thread that works or keeps the CPU busy. `endBusy` ends
        the processes they leave on the CPU. Returns the titles that did not stop. */
    async pause(threadIds: string[], { everything, endBusy }: { everything: boolean; endBusy: boolean }): Promise<{ paused: number; failed: string[] }> {
      const [running, scan, busy] = await Promise.all([deps.running(), deps.scan().catch(() => null), deps.busyCpu()]);
      const working = new Set(running);
      const jobs = scan?.jobs ?? [];
      const spinning = jobs.filter((job) => isSpinning(job, busy)).map((job) => job.threadId);
      const busyIds = [...jobs.filter((job) => isLeftBusy(job, busy)).map((job) => job.threadId), ...spinning];
      const wanted = [...new Set(everything ? [...threadIds, ...running, ...busyIds] : threadIds)];
      const [found, behind] = await Promise.all([Promise.all(wanted.map((id) => deps.thread(id))), deps.background(wanted).catch(() => [])]);
      const facts = found.filter((each) => each !== null);
      // Its agent would start a turn by itself when that work ends. It has not finished, so it is sent on later.
      for (const id of behind) working.add(id);
      // One that ended on a form goes on with the user's answers: a message of ours would take the form away.
      const forms = new Set(behind.length === 0 ? [] : await deps.asking(behind.filter((id) => !running.includes(id))).catch(() => []));
      // The pause holds before anything stops, so nothing that stops can wake something else.
      const pausedAt = deps.now();
      if (everything) store.startQuiet(pausedAt);
      for (const { id, title, parentId } of facts) {
        const before = store.get(id);
        const wasRunning = (working.has(id) && !forms.has(id)) || (before?.wasRunning ?? false);
        store.save({ threadId: id, title, parentId, wasRunning, pausedAt, ended: before?.ended ?? [], state: "paused", error: null });
      }
      deps.changed();
      // Not after the stops: one agent that hangs would keep every busy process alive.
      if (endBusy) void sweep(facts.map((each) => each.id));
      const parents = new Map(facts.map((each) => [each.id, each.parentId]));
      const failed: string[] = [];
      for (const level of byDepth(facts.filter((each) => working.has(each.id) || spinning.includes(each.id)), (id) => parents.get(id) ?? null))
        await Promise.all(
          level.map(({ id, title }) => {
            // The user may have sent it on while the threads below it were stopping.
            if (!isPaused(id)) return;
            const stopped = deps.stop(id).catch((error: unknown) => {
              deps.warn(`could not stop ${id}: ${message(error)}`);
              failed.push(title);
            });
            return Promise.race([stopped, deps.sleep(STOP_WAIT_MS)]);
          }),
        );
      deps.changed();
      return { paused: facts.length, failed };
    },

    /** Marks threads to go on, or everything; they start one after another. */
    async resume(threadIds: string[] | null): Promise<{ resuming: number }> {
      if (threadIds === null) store.endQuiet();
      const rows = threadIds === null ? store.rows() : threadIds.map((id) => store.get(id)).filter((row) => row !== undefined);
      for (const row of rows) store.save({ ...row, state: "resuming", error: null });
      deps.changed();
      if (threadIds === null) await deps.recheck();
      void startDrain();
      return { resuming: rows.length };
    },

    /** bb asks before every message it sends. */
    decide(ask: Ask): Verdict {
      const verdict = judge(store.hold(), ask);
      if (verdict === "release") letGo(ask.threadId);
      if (verdict === "wait") waited.add(ask.threadId);
      return verdict;
    },

    /** A queued message went out. While its thread is on pause only «Send now» does that: it skips `decide`. */
    onDispatched(threadId: string) {
      if (isPaused(threadId) && waited.has(threadId)) letGo(threadId);
    },

    /** A paused thread that works anyway: stop it again, or take it off the pause when the user sent it on. */
    async onActive(threadId: string) {
      const row = store.get(threadId);
      if (row?.state !== "paused") return;
      if (deps.now() - row.pausedAt >= LATE_START_MS) return letGo(threadId);
      // «Send now» starts a turn as well, and its own event can come after this one.
      await deps.sleep(SEND_NOW_MS);
      const held = store.get(threadId);
      if (held?.state !== "paused") return;
      // This stop cuts a turn short, whatever the thread did when the pause began: it is sent on later.
      store.save({ ...held, wasRunning: true });
      await deps.stop(threadId);
    },

    forget(threadId: string) {
      if (store.get(threadId) === undefined) return;
      store.remove(threadId);
      deps.changed();
    },

    /** Goes on with what a restart cut short. */
    startDrain,
    dispose() {
      disposed = true;
    },
  };
}
