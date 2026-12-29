// Automations on pause: turned off in bb's automations plugin, remembered here so that they are seen and turned on again.
import { z } from "zod";
import type { PausedSchedule, Store } from "./store";

const automationSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  trigger: z.object({ triggerType: z.enum(["once", "schedule"]), runAt: z.number().optional() }),
  nextRunAt: z.number().nullable(),
});
export type Automation = z.infer<typeof automationSchema>;
/** What `automations_overview`, `_runs` and `_run` answer, as far as it is used here. */
export const automationsSchema = z.object({ automations: z.array(z.object({ automation: z.object({ id: z.string() }).loose() })) });
const run = z.object({ startedAt: z.number() });
export const runsSchema = z.object({ runs: z.array(run) });
export const runSchema = z.object({ run });

export interface Listed {
  readable: Automation[];
  /** Ids bb lists without their data, because it cannot read them itself. */
  broken: string[];
}
export function readAutomations({ automations }: z.infer<typeof automationsSchema>): Listed {
  const listed: Listed = { readable: [], broken: [] };
  for (const { automation } of automations) {
    const read = automationSchema.safeParse(automation);
    if (read.success) listed.readable.push(read.data);
    else listed.broken.push(automation.id);
  }
  return listed;
}

type Target = { projectId: string; automationId: string };
export interface SchedulesDeps {
  store: Store;
  /** Null while bb's automations are turned off. */
  list: () => Promise<Listed | null>;
  /** When it last ran, by schedule or by hand; null for never. */
  lastRun: (target: Target) => Promise<number | null>;
  turn: (on: boolean, target: Target) => Promise<void>;
  /** When the run began: bb answers with the old one while that still goes. `key` keeps a second click from running it twice. */
  start: (target: Target, key: string) => Promise<number>;
  changed: () => void;
  warn: (message: string) => void;
  now: () => number;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const target = (row: { id: string; projectId: string }): Target => ({ projectId: row.projectId, automationId: row.id });
const onlyTime = ({ trigger }: Automation) => (trigger.triggerType === "once" ? (trigger.runAt ?? null) : null);
/** Its only time has passed: bb does not turn it on any more, it can only be run by hand. */
export const isMissed = (row: Pick<PausedSchedule, "runAt">, now: number) => row.runAt !== null && row.runAt <= now;

export function createSchedules({ store, list, lastRun, turn, start, changed, warn, now }: SchedulesDeps) {
  let queue: Promise<unknown> = Promise.resolve();
  let moving = 0;
  let moves = 0;
  let unread = false;
  /** One at a time: a resume that ends late must not undo the pause pressed after it. */
  function move<T>(work: () => Promise<T>): Promise<T> {
    moving += 1;
    moves += 1;
    const done = queue.then(work).finally(() => {
      moving -= 1;
      moves += 1;
      changed();
    });
    queue = done.catch(() => undefined);
    return done;
  }
  /** Run by hand on bb's own page after its time: it must not be offered again. A run before that does not replace it. */
  const isDone = async (row: PausedSchedule) => isMissed(row, now()) && ((await lastRun(target(row))) ?? 0) > Math.max(row.pausedAt, row.runAt!);

  /** Brings the rows in line with what the user has done to the automations elsewhere. */
  async function follow({ readable, broken }: Listed, isCurrent: () => boolean) {
    const known = new Map(readable.map((each) => [each.id, each]));
    const rows = store.schedules().filter((row) => !broken.includes(row.id));
    const ran = await Promise.all(rows.map((row) => isDone(row).catch(() => false)));
    if (!isCurrent()) return;
    rows.forEach((row, index) => {
      const found = known.get(row.id);
      if (found === undefined || found.enabled || ran[index]) return store.removeSchedule(row.id);
      const runAt = onlyTime(found);
      if (found.name !== row.name || runAt !== row.runAt) store.saveSchedule({ ...row, name: found.name, runAt });
    });
  }

  return {
    /** Automations that are on and those on pause, of one moment. */
    async read(): Promise<{ on: Automation[]; paused: PausedSchedule[]; problem: string | null }> {
      let on: Automation[] = [];
      let problem: string | null = null;
      try {
        // Read again when a pause or a resume went through meanwhile.
        for (let attempt = 0; attempt < 3; attempt++) {
          const before = moves;
          const isCurrent = () => moving === 0 && moves === before;
          const listed = await list();
          if (listed !== null && isCurrent()) await follow(listed, isCurrent);
          on = listed?.readable.filter((each) => each.enabled) ?? [];
          if (moves === before) break;
        }
        unread = false;
      } catch (error) {
        problem = message(error);
        if (!unread) warn(`automations are not readable: ${problem}`);
        unread = true;
      }
      const paused = store.schedules();
      return { on: on.filter((each) => !paused.some((row) => row.id === each.id)), paused, problem };
    },

    async pause(ids: string[]): Promise<{ paused: number; failed: string[] }> {
      if (ids.length === 0) return { paused: 0, failed: [] };
      return move(async () => {
        const failed: string[] = [];
        let found: Automation[];
        try {
          found = ((await list())?.readable ?? []).filter((each) => each.enabled && ids.includes(each.id));
        } catch (error) {
          warn(`could not pause automations: ${message(error)}`);
          return { paused: 0, failed: ["расписания"] };
        }
        await Promise.all(
          found.map(async (each) => {
            // Remembered first: an automation that is off and listed nowhere would be lost.
            const row = { id: each.id, projectId: each.projectId, name: each.name, runAt: onlyTime(each), pausedAt: now(), error: null };
            store.saveSchedule(row);
            try {
              await turn(false, target(each));
            } catch (error) {
              warn(`could not pause ${each.id}: ${message(error)}`);
              // Only the answer may be lost: the next read drops the row when the automation is still on.
              store.saveSchedule({ ...row, error: message(error).slice(0, 300) });
              failed.push(each.name);
            }
          }),
        );
        return { paused: found.length - failed.length, failed };
      });
    },

    /** Turns the given ones on, or all. A missed one stays listed: whether it still has to run is the user's call. */
    resume: (ids: string[] | null): Promise<void> =>
      move(async () => {
        const rows = store.schedules().filter((row) => (ids === null || ids.includes(row.id)) && !isMissed(row, now()));
        await Promise.all(
          rows.map(async (row) => {
            try {
              await turn(true, target(row));
              store.removeSchedule(row.id);
            } catch (error) {
              warn(`could not resume ${row.id}: ${message(error)}`);
              store.saveSchedule({ ...row, error: message(error).slice(0, 300) });
            }
          }),
        );
      }),

    /** Runs a missed one now. */
    run: (id: string): Promise<void> =>
      move(async () => {
        const row = store.schedules().find((each) => each.id === id);
        if (row === undefined) return;
        if (await isDone(row)) {
          store.removeSchedule(id);
          throw new Error("уже запускалось во время паузы, второй раз не запускаю");
        }
        const startedAt = await start(target(row), `pause-${row.pausedAt}`);
        if (startedAt < row.pausedAt) throw new Error("ещё идёт прошлый запуск, новый не начался");
        store.removeSchedule(id);
      }),

    /** Takes it off the list; the automation stays off. */
    forget: (id: string): Promise<void> => move(async () => store.removeSchedule(id)),
  };
}
