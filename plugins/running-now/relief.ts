// The game mode: lets go of what the user chose, remembers how, and brings it back. Steps go one at a time.
import type { App, Container, Game, Job, Scan } from "./host-contract";
import { DOCKER_APP } from "./levers";
import { appItem, buildItems, findStands, standItem, standsToStop, threadItem, WINDOW, type Stand, type ThreadPlace } from "./relief-items";
import type { Mode, Relief, ReliefItem } from "./schema";
import type { ReliefEntry, ReliefState, Store } from "./store";

export interface ReliefDeps {
  store: Store;
  running: () => Promise<string[]>;
  scan: () => Promise<Scan>;
  /** Every thread that is not archived. */
  threads: () => Promise<ThreadPlace[]>;
  game: () => Promise<Game | null>;
  surroundings: () => Promise<{ apps: App[]; containers: Container[] | null; window: number[] }>;
  slow: (threadIds: string[], on: boolean) => Promise<void>;
  containers: (ids: string[], action: "stop" | "start") => Promise<{ failed: string[]; missing: string[] }>;
  apps: (ids: string[], action: "quit" | "open") => Promise<{ left: string[] }>;
  /** Stops threads and holds what others send them. */
  pause: (threadIds: string[]) => Promise<{ failed: string[] }>;
  resume: (threadIds: string[]) => Promise<void>;
  /** Ends the agents of threads that have finished; their messages do not wait. Returns the ids that did not end. */
  unload: (threadIds: string[]) => Promise<string[]>;
  busyCpu: () => Promise<number>;
  changed: () => void;
  warn: (message: string) => void;
  now: () => number;
}

/** An app or a container that was let go and runs again was started by the user: it is not ours to bring back. */
const SETTLED_MS = 20_000;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const threadOf = (row: { id: string }) => row.id.slice(threadItem("").length);
const bundleOf = (row: { id: string }) => row.id.slice(appItem("").length);

export interface Choice {
  id: string;
  mode: Mode;
  /** Whether the thread worked when the user chose: one that has started since is not cut off. */
  working?: boolean;
  /** Switched by the user, not by a preset: for an app it is remembered. */
  byHand?: boolean;
}

interface Seen {
  supported: boolean;
  items: ReliefItem[];
  stands: Stand[];
  listed: Set<string>;
  jobs: Job[];
}

export function createRelief(deps: ReliefDeps) {
  const { store } = deps;
  let queue: Promise<unknown> = Promise.resolve();
  /** Steps that run or wait, oldest first. */
  const steps: NonNullable<Relief["busy"]>[] = [];
  let sweeping: Promise<void> | null = null;
  let problems: string[] = [];
  /** Brought back one by one: such a thread is not slowed again for its parent's sake. */
  const spared = new Set<string>();
  const [oldest] = store.relief();
  if (oldest !== undefined && store.reliefState() === null) store.startRelief({ since: oldest.at, game: null, before: null });

  const save = (row: Pick<ReliefEntry, "id" | "kind" | "mode" | "title"> & Partial<ReliefEntry>) => store.saveRelief({ at: deps.now(), error: null, containers: [], threads: [], held: false, ...row });

  /** The mode is over once nothing is left to bring back. */
  function settle() {
    if (store.relief().length > 0 || store.reliefState() === null) return;
    store.endRelief();
    spared.clear();
  }

  /** Drops what the user has already brought back by hand. */
  function follow(around: { apps: App[]; containers: Container[] | null }, known: ReadonlySet<string>) {
    if (steps.length > 0) return;
    const settled = (row: ReliefEntry) => deps.now() - row.at > SETTLED_MS;
    for (const row of store.relief()) {
      if (row.kind === "thread" && !known.has(threadOf(row))) store.removeRelief(row.id);
      if (row.kind === "app" && settled(row) && around.apps.some((app) => app.id === bundleOf(row))) store.removeRelief(row.id);
      if (row.kind === "stand" && settled(row) && around.containers !== null && row.containers.every((each) => around.containers!.some((now) => now.id === each.id))) store.removeRelief(row.id);
    }
    settle();
  }

  async function look(): Promise<Seen> {
    const [scan, running, threads, around, busyCpu] = await Promise.all([
      deps.scan(),
      deps.running(),
      deps.threads(),
      deps.surroundings().catch((error: unknown) => {
        deps.warn(`could not look around: ${message(error)}`);
        return { apps: [], containers: null, window: [] };
      }),
      deps.busyCpu(),
    ]);
    const places = new Map(threads.map((thread) => [thread.id, thread]));
    follow(around, new Set(places.keys()));
    const stands = findStands(around.containers ?? [], threads);
    const taken = new Set(store.relief().map((row) => row.id));
    const paused = new Set(store.rows().map((row) => row.threadId));
    const items = buildItems({ running, jobs: scan.jobs, threads: places, stands, apps: around.apps, window: around.window, busyCpu, taken, paused, choice: store.choice });
    return { supported: scan.supported, items, stands, listed: new Set([...running, ...scan.jobs.map((job) => job.threadId)]), jobs: scan.jobs };
  }

  /** One at a time, the sweep too: an undo pressed while things are still being let go waits for them. */
  function inTurn(work: () => Promise<void>): Promise<void> {
    const done = queue.then(work);
    queue = done.catch(() => undefined);
    return done;
  }
  function step(kind: "apply" | "undo", work: () => Promise<void>): Promise<void> {
    steps.push(kind);
    deps.changed();
    return inTurn(async () => {
      problems = [];
      try {
        await work();
      } catch (error) {
        deps.warn(`game mode, ${kind}: ${message(error)}`);
        problems.push(message(error).slice(0, 300));
      } finally {
        steps.shift();
        settle();
        deps.changed();
      }
    });
  }

  async function stopStands(stands: Stand[]) {
    await Promise.all(
      stands.map(async ({ name, containers, threads }) => {
        const id = standItem(name);
        // A stand stopped before, with a part of it started since: the rest is still ours to start.
        const earlier = store.relief().find((row) => row.id === id);
        const all = new Map([...(earlier?.containers ?? []), ...containers].map((each) => [each.id, { id: each.id, name: each.name }]));
        const row = { id, kind: "stand" as const, mode: "stop" as const, title: name, containers: [...all.values()], threads: [...new Set([...(earlier?.threads ?? []), ...threads.map((thread) => thread.id)])] };
        // Remembered first: a restart in between must not lose what was stopped.
        save(row);
        const { failed, missing } = await deps.containers(containers.map((each) => each.id), "stop");
        if (failed.length > 0) problems.push(`Стенд ${name} остановился не весь`);
        if (missing.length === 0) return;
        // One that did not answer in time may still stop, so it stays on the list: starting a running one does no harm.
        const left = row.containers.filter((each) => !missing.includes(each.id));
        if (left.length === 0) store.removeRelief(id);
        else save({ ...row, containers: left });
      }),
    );
  }

  async function closeApps(apps: ReliefItem[]) {
    const quit = async (items: ReliefItem[]) => {
      if (items.length === 0) return;
      for (const item of items) save({ id: item.id, kind: "app", mode: "stop", title: item.title });
      const { left } = await deps.apps(items.map(bundleOf), "quit");
      for (const item of items.filter((each) => left.includes(bundleOf(each)))) {
        store.removeRelief(item.id);
        problems.push(bundleOf(item) === DOCKER_APP ? "Docker не закрыт: в нём ещё работают контейнеры, или он не ответил" : `${item.title} не закрылся: возможно, спрашивает о несохранённом`);
      }
    };
    await quit(apps.filter((item) => bundleOf(item) !== DOCKER_APP));
    await quit(apps.filter((item) => bundleOf(item) === DOCKER_APP));
  }

  async function letGo(choices: ReadonlyMap<string, Choice>, before: ReliefState["before"]) {
    const [seen, game] = await Promise.all([look(), deps.game().catch(() => null)]);
    const chosen = (mode: Mode, kind: ReliefItem["kind"]) => seen.items.filter((item) => item.kind === kind && choices.get(item.id)?.mode === mode);
    for (const item of seen.items) {
      const choice = choices.get(item.id);
      if (item.kind === "app" && choice?.byHand === true) store.saveChoice(item.id, choice.mode);
      if (item.kind === "thread" && choice !== undefined && choice.mode !== "keep") spared.delete(threadOf(item));
    }
    if (store.reliefState() === null) store.startRelief({ since: deps.now(), game: game?.name ?? null, before });

    for (const item of chosen("soft", "window")) save({ id: item.id, kind: "window", mode: "soft", title: item.title });
    deps.changed();
    // Offered as finished, but it has got work since: slower, not cut off.
    const restarted = chosen("stop", "thread").filter((item) => item.working && choices.get(item.id)!.working === false);
    problems.push(...restarted.map((item) => `«${item.title}» снова работает: замедлен, а не остановлен`));
    // One that has finished since is slowed as well: it may wake.
    const softer = [...chosen("soft", "thread"), ...restarted];
    for (const item of softer) save({ id: item.id, kind: "thread", mode: "soft", title: item.title });
    if (softer.length > 0) await deps.slow(softer.map(threadOf), true);
    deps.changed();

    const stopping = chosen("stop", "thread").filter((item) => !restarted.includes(item));
    const ids = new Set(stopping.map(threadOf));
    const working = stopping.filter((item) => item.working);
    if (working.length > 0) {
      for (const item of working) save({ id: item.id, kind: "thread", mode: "stop", title: item.title, held: true });
      const { failed } = await deps.pause(working.map(threadOf));
      problems.push(...failed.map((title) => `«${title}» не остановился`));
      deps.changed();
    }
    // A thread that has finished is not held: a parent that goes on may still write to it.
    const finished = stopping.filter((item) => !item.working);
    if (finished.length > 0) {
      for (const item of finished) save({ id: item.id, kind: "thread", mode: "stop", title: item.title });
      // Looked at again: one that has got work since is not cut off, the sweep slows it instead.
      const [running, threads] = await Promise.all([deps.running(), deps.threads()]);
      const awake = new Set([...running, ...threads.filter((thread) => thread.waits).map((thread) => thread.id)]);
      const left = await deps.unload(finished.map(threadOf).filter((id) => !awake.has(id)));
      for (const item of finished.filter((each) => left.includes(threadOf(each)))) {
        store.removeRelief(item.id);
        problems.push(`«${item.title}» не выгрузился`);
      }
      deps.changed();
    }
    const alone = new Set(chosen("stop", "stand").map((item) => item.id));
    await stopStands([...standsToStop(seen.stands, ids, seen.listed), ...seen.stands.filter((stand) => alone.has(standItem(stand.name)))]);
    deps.changed();
    await closeApps(chosen("stop", "app"));
  }

  /** Off the list only when it is back; what fails stays there with the reason, and the rest goes on. */
  async function restore(some: ReliefEntry[], work: () => Promise<string[]>) {
    if (some.length === 0) return;
    try {
      const left = await work();
      for (const row of some) left.includes(row.id) ? stuck(row, "Не открылось", row.title) : store.removeRelief(row.id);
    } catch (error) {
      deps.warn(`game mode, undo: ${message(error)}`);
      for (const row of some) store.saveRelief({ ...row, error: message(error).slice(0, 300) });
    }
    deps.changed();
  }
  /** An app or a container that did not start twice, for the same reason, would keep the mode on for ever. */
  function stuck(row: ReliefEntry, error: string, name: string) {
    if (row.error !== error) return store.saveRelief({ ...row, error });
    store.removeRelief(row.id);
    problems.push(`${name}: не запускается и со второго раза, в списке больше нет`);
  }
  const openApps = (apps: ReliefEntry[]) => restore(apps, async () => (await deps.apps(apps.map(bundleOf), "open")).left.map(appItem));

  async function bringBack(ids: string[] | null) {
    const asked = store.relief().filter((row) => ids === null || ids.includes(row.id));
    const back = asked.filter((row) => row.kind === "thread").map(threadOf);
    if (ids !== null) for (const id of back) spared.add(id);
    // A thread needs its stand.
    const rows = ids === null ? asked : [...asked, ...store.relief().filter((row) => row.kind === "stand" && !asked.includes(row) && row.threads.some((id) => back.includes(id)))];
    const of = (kind: ReliefEntry["kind"], mode?: Mode) => rows.filter((row) => row.kind === kind && (mode === undefined || row.mode === mode));
    await restore(of("window"), async () => []);
    const soft = of("thread", "soft");
    await restore(soft, async () => {
      await deps.slow(soft.map(threadOf), false);
      return [];
    });
    // Containers before the threads that work with them.
    const stands = of("stand");
    if (stands.length > 0) await startStands(stands);
    else await openApps(of("app").filter((row) => bundleOf(row) === DOCKER_APP));
    const stopped = of("thread", "stop");
    await restore(stopped, async () => {
      const held = stopped.filter((row) => row.held).map(threadOf).filter((id) => store.get(id) !== undefined);
      if (held.length > 0) await deps.resume(held);
      return [];
    });
    await openApps(of("app").filter((row) => bundleOf(row) !== DOCKER_APP));
  }

  async function startStands(rows: ReliefEntry[]) {
    // No container starts while Docker is closed.
    if (rows.length > 0) await openApps(store.relief().filter((row) => row.id === appItem(DOCKER_APP)));
    for (const row of rows) {
      try {
        const { failed, missing } = await deps.containers(row.containers.map((each) => each.id), "start");
        const names = (ids: string[]) => row.containers.filter((each) => ids.includes(each.id)).map((each) => each.name).join(", ");
        if (missing.length > 0) problems.push(`Контейнеров уже нет: ${names(missing)}`);
        if (failed.length > 0) stuck({ ...row, containers: row.containers.filter((each) => failed.includes(each.id)) }, `Не запустились: ${names(failed)}`, `Стенд ${row.title}`);
        else store.removeRelief(row.id);
      } catch (error) {
        deps.warn(`game mode, stand: ${message(error)}`);
        store.saveRelief({ ...row, error: message(error).slice(0, 300) });
      }
      deps.changed();
    }
  }

  /** A finished thread that somebody woke, or a new child of a slowed one, goes on slowly too, with its stand. */
  async function slowWoken() {
    // Taken off the pause, by a message of the user for one: from here on it is like an unloaded one.
    for (const row of store.relief()) if (row.kind === "thread" && row.mode === "stop" && row.held && store.get(threadOf(row)) === undefined) store.saveRelief({ ...row, held: false });
    const state = store.reliefState();
    const rows = new Map(store.relief().filter((row) => row.kind === "thread").map((row) => [threadOf(row), row]));
    if (state === null || rows.size === 0) return;
    const [running, threads] = await Promise.all([deps.running(), deps.threads()]);
    // A look from the page may have ended the mode meanwhile.
    if (store.reliefState() === null) return;
    const places = new Map(threads.map((thread) => [thread.id, thread]));
    const isUnderSlow = (id: string) => {
      let at = places.get(id)?.parentId ?? null;
      if (spared.has(id)) return false;
      for (let step = 0; at !== null && step < 50 && !spared.has(at); step++) {
        if (rows.get(at)?.mode === "soft") return true;
        at = places.get(at)?.parentId ?? null;
      }
      return false;
    };
    const woken = running.filter((id) => {
      const row = rows.get(id);
      if (row !== undefined) return row.mode === "stop" && !row.held;
      return (places.get(id)?.createdAt ?? 0) > state.since && isUnderSlow(id);
    });
    if (woken.length === 0) return;
    for (const id of woken) save({ id: threadItem(id), kind: "thread", mode: "soft", title: rows.get(id)?.title ?? places.get(id)!.title });
    await startStands(store.relief().filter((row) => row.kind === "stand" && row.threads.some((id) => woken.includes(id))));
    deps.changed();
  }

  return {
    async read(): Promise<Relief> {
      const [{ supported, items, jobs }, game] = await Promise.all([look(), deps.game().catch(() => null)]);
      const state = store.reliefState();
      return {
        supported,
        game,
        on: state === null ? null : { ...state, rows: store.relief().map(({ containers: _, ...row }) => ({ ...row, pids: jobs.filter((job) => row.id === threadItem(job.threadId)).flatMap((job) => job.pids) })) },
        busy: steps[0] ?? null,
        problems,
        items,
      };
    },
    async state() {
      const state = store.reliefState();
      // A failed look is not a closed game: the caller keeps what it knew.
      const game = await deps.game();
      return { game: game === null ? null : { key: game.key, name: game.name }, on: state === null ? null : { since: state.since, game: state.game, changes: store.relief().length }, busy: steps.length > 0 };
    },
    isStill: () => store.relief().some((row) => row.id === WINDOW),
    apply: (choices: Choice[], before: ReliefState["before"]) => step("apply", () => letGo(new Map(choices.map((choice) => [choice.id, choice])), before)),
    undo: (ids: string[] | null) => step("undo", () => bringBack(ids)),

    /** What a slowed thread starts later: bb starts its agent anew for a turn. */
    sweep(): Promise<void> {
      sweeping ??= inTurn(async () => {
        settle();
        await slowWoken();
        const ids = store.relief().filter((row) => row.kind === "thread" && row.mode === "soft").map(threadOf);
        if (ids.length > 0) await deps.slow(ids, true);
      }).finally(() => {
        sweeping = null;
      });
      return sweeping;
    },
    /** A turn of this thread may have to be slowed. */
    concerns: (threadId: string, parentId: string | null) => store.relief().some((row) => row.kind === "thread" && (threadOf(row) === threadId || threadOf(row) === parentId)),
  };
}
export type ReliefEngine = ReturnType<typeof createRelief>;
