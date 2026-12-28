// What is on pause, kept in the plugin's database: a pause outlives a restart of bb or of the machine.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { HoldState } from "./hold";
import type { Mode, ReliefRow } from "./schema";

export interface PausedRow {
  threadId: string;
  title: string;
  parentId: string | null;
  /** It worked when it was paused, so resuming sends it on. */
  wasRunning: boolean;
  pausedAt: number;
  /** Names of the processes ended with it. */
  ended: string[];
  state: "paused" | "resuming";
  /** Why the last attempt to resume it failed. */
  error: string | null;
}

/** An automation this plugin has turned off. */
export interface PausedSchedule {
  id: string;
  projectId: string;
  name: string;
  /** The only time it was to run at; null when it repeats. */
  runAt: number | null;
  pausedAt: number;
  error: string | null;
}

/** One thing the game mode has changed, with what it takes to bring it back. */
export interface ReliefEntry extends ReliefRow {
  containers: { id: string; name: string }[];
  /** The threads a stand was stopped with: one that wakes up needs it again. */
  threads: string[];
}
export interface ReliefState {
  since: number;
  game: string | null;
  before: { cpu: number; mem: number; gpu: number | null } | null;
}

type Storage = BbPluginApi["storage"];

interface Stored {
  thread_id: string;
  title: string;
  parent_id: string | null;
  was_running: number;
  paused_at: number;
  ended: string;
  state: PausedRow["state"];
  error: string | null;
}

export function createStore(storage: Storage) {
  const db = storage.database();
  storage.migrate(db, [
    `CREATE TABLE paused (thread_id TEXT PRIMARY KEY, title TEXT NOT NULL, parent_id TEXT, was_running INTEGER NOT NULL, paused_at INTEGER NOT NULL, ended TEXT NOT NULL, state TEXT NOT NULL, error TEXT)`,
    `CREATE TABLE quiet (id INTEGER PRIMARY KEY CHECK (id = 1), since INTEGER NOT NULL, released TEXT NOT NULL)`,
    `CREATE TABLE schedules (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, run_at INTEGER, paused_at INTEGER NOT NULL, error TEXT)`,
    `CREATE TABLE relief (id TEXT PRIMARY KEY, kind TEXT NOT NULL, mode TEXT NOT NULL, title TEXT NOT NULL, at INTEGER NOT NULL, error TEXT, containers TEXT NOT NULL)`,
    `CREATE TABLE relief_state (one INTEGER PRIMARY KEY CHECK (one = 1), since INTEGER NOT NULL, game TEXT, before TEXT)`,
    `CREATE TABLE relief_choice (id TEXT PRIMARY KEY, mode TEXT NOT NULL)`,
    `ALTER TABLE relief ADD COLUMN held INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE relief ADD COLUMN threads TEXT NOT NULL DEFAULT '[]'`,
  ]);

  const rows = new Map<string, PausedRow>();
  for (const row of db.prepare("SELECT * FROM paused ORDER BY rowid").all() as Stored[])
    rows.set(row.thread_id, {
      threadId: row.thread_id,
      title: row.title,
      parentId: row.parent_id,
      wasRunning: row.was_running === 1,
      pausedAt: row.paused_at,
      ended: JSON.parse(row.ended) as string[],
      state: row.state,
      error: row.error,
    });
  const saved = db.prepare("SELECT since, released FROM quiet").get() as { since: number; released: string } | undefined;
  let quiet: { since: number; released: Set<string> } | null = saved === undefined ? null : { since: saved.since, released: new Set(JSON.parse(saved.released) as string[]) };

  const schedules = new Map<string, PausedSchedule>();
  for (const row of db.prepare("SELECT id, project_id AS projectId, name, run_at AS runAt, paused_at AS pausedAt, error FROM schedules ORDER BY rowid").all() as PausedSchedule[]) schedules.set(row.id, { ...row });

  const relief = new Map<string, ReliefEntry>();
  for (const row of db.prepare("SELECT * FROM relief ORDER BY rowid").all() as (Omit<ReliefEntry, "containers" | "threads" | "held"> & { containers: string; threads: string; held: number })[])
    relief.set(row.id, { ...row, held: row.held === 1, containers: JSON.parse(row.containers) as ReliefEntry["containers"], threads: JSON.parse(row.threads) as string[] });
  const savedState = db.prepare("SELECT since, game, before FROM relief_state").get() as { since: number; game: string | null; before: string | null } | undefined;
  let reliefState: ReliefState | null = savedState === undefined ? null : { since: savedState.since, game: savedState.game, before: savedState.before === null ? null : (JSON.parse(savedState.before) as ReliefState["before"]) };
  const choices = new Map((db.prepare("SELECT id, mode FROM relief_choice").all() as { id: string; mode: Mode }[]).map((row) => [row.id, row.mode]));
  const putRelief = db.prepare("INSERT OR REPLACE INTO relief (id, kind, mode, title, at, error, containers, held, threads) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const dropRelief = db.prepare("DELETE FROM relief WHERE id = ?");
  const putState = db.prepare("INSERT OR REPLACE INTO relief_state VALUES (1, ?, ?, ?)");
  const dropState = db.prepare("DELETE FROM relief_state");
  const putChoice = db.prepare("INSERT OR REPLACE INTO relief_choice VALUES (?, ?)");

  const put = db.prepare("INSERT OR REPLACE INTO paused VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const drop = db.prepare("DELETE FROM paused WHERE thread_id = ?");
  const putQuiet = db.prepare("INSERT OR REPLACE INTO quiet VALUES (1, ?, ?)");
  const dropQuiet = db.prepare("DELETE FROM quiet");
  const putSchedule = db.prepare("INSERT OR REPLACE INTO schedules VALUES (?, ?, ?, ?, ?, ?)");
  const dropSchedule = db.prepare("DELETE FROM schedules WHERE id = ?");

  return {
    /** Read on every message bb sends, so it comes from memory. */
    hold: (): HoldState => ({ paused: rows, quiet }),
    rows: () => [...rows.values()],
    get: (threadId: string) => rows.get(threadId),
    save(row: PausedRow) {
      put.run(row.threadId, row.title, row.parentId, row.wasRunning ? 1 : 0, row.pausedAt, JSON.stringify(row.ended), row.state, row.error);
      rows.set(row.threadId, row);
    },
    remove(threadId: string) {
      drop.run(threadId);
      rows.delete(threadId);
    },
    schedules: () => [...schedules.values()],
    saveSchedule(row: PausedSchedule) {
      putSchedule.run(row.id, row.projectId, row.name, row.runAt, row.pausedAt, row.error);
      schedules.set(row.id, row);
    },
    removeSchedule(id: string) {
      dropSchedule.run(id);
      schedules.delete(id);
    },
    startQuiet(since: number) {
      quiet = { since, released: new Set() };
      putQuiet.run(since, "[]");
    },
    /** Lets one thread through while everything else stays on pause. */
    release(threadId: string) {
      if (quiet === null || quiet.released.has(threadId)) return;
      quiet.released.add(threadId);
      putQuiet.run(quiet.since, JSON.stringify([...quiet.released]));
    },
    relief: () => [...relief.values()],
    reliefState: () => reliefState,
    saveRelief(row: ReliefEntry) {
      putRelief.run(row.id, row.kind, row.mode, row.title, row.at, row.error, JSON.stringify(row.containers), row.held ? 1 : 0, JSON.stringify(row.threads));
      relief.set(row.id, row);
    },
    removeRelief(id: string) {
      dropRelief.run(id);
      relief.delete(id);
    },
    endRelief() {
      dropState.run();
      reliefState = null;
    },
    startRelief(state: ReliefState) {
      putState.run(state.since, state.game, state.before === null ? null : JSON.stringify(state.before));
      reliefState = state;
    },
    /** What the user last chose for an app. */
    choice: (id: string): Mode | null => choices.get(id) ?? null,
    saveChoice(id: string, mode: Mode) {
      if (choices.get(id) === mode) return;
      putChoice.run(id, mode);
      choices.set(id, mode);
    },
    endQuiet() {
      quiet = null;
      dropQuiet.run();
    },
  };
}
export type Store = ReturnType<typeof createStore>;
