// The todo list by day, kept in the plugin's database. See README, "How todos are stored".
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const todoSchema = z.object({
  id: z.string(),
  title: z.string(),
  done: z.boolean(),
  /** Local day it was added to, YYYY-MM-DD. */
  day: z.string(),
  /** Local day it counts as finished on; null while open. */
  doneDay: z.string().nullable(),
});
export type Todo = z.infer<typeof todoSchema>;

// Append-only: the host rejects a shipped statement that changed, even in whitespace.
// A new shape is a new statement at the end.
export const MIGRATIONS = [
  `CREATE TABLE todos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  day TEXT NOT NULL,
  done_day TEXT,
  removed_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT`,
  // Token usage, see usage.ts: how far each session log was read, and its tokens by hour.
  `CREATE TABLE usage_files (
  path TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  session_id TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms REAL NOT NULL,
  read_offset INTEGER NOT NULL,
  carry TEXT NOT NULL
) STRICT`,
  `CREATE TABLE usage_hours (
  path TEXT NOT NULL,
  hour INTEGER NOT NULL,
  tokens INTEGER NOT NULL,
  weighted REAL NOT NULL,
  PRIMARY KEY (path, hour)
) STRICT`,
  `CREATE INDEX usage_hours_by_hour ON usage_hours (hour)`,
  `CREATE TABLE usage_sessions (
  provider TEXT NOT NULL,
  session_id TEXT NOT NULL,
  ai_title TEXT,
  custom_title TEXT,
  app_title TEXT,
  app_session_id TEXT,
  thread_id TEXT,
  PRIMARY KEY (provider, session_id)
) STRICT`,
  `CREATE TABLE usage_limits (
  provider TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  used_percent REAL NOT NULL,
  resets_at INTEGER NOT NULL,
  window_weighted REAL NOT NULL,
  PRIMARY KEY (provider, observed_at)
) STRICT`,
  // «Диск», see disk.ts: bytes per chart row at each scan, and every cleanup attempt. Rows are only added.
  `CREATE TABLE disk_scans (
  scanned_at INTEGER NOT NULL,
  area TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (scanned_at, area)
) STRICT`,
  `CREATE TABLE disk_cleanup_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  message TEXT NOT NULL
) STRICT`,
  // The calendar of «Токены и лимиты»: what usage_hours does not split. Written and dropped together with it.
  `CREATE TABLE usage_detail (
  path TEXT NOT NULL,
  hour INTEGER NOT NULL,
  read_tokens INTEGER NOT NULL,
  written_tokens INTEGER NOT NULL,
  messages INTEGER NOT NULL,
  PRIMARY KEY (path, hour)
) STRICT`,
];

/** Copies of the database kept: one per day, and one per plugin load (an hour apart at most). */
export const DAILY_COPIES = 14;
export const LOAD_COPIES = 10;
const LOAD_COPY_EVERY_MS = 60 * 60_000;

/** A file-name-safe UTC time that sorts by time. */
const stamp = (date: Date) => date.toISOString().replace(/[:.]/g, "-");

const COLUMNS = "id, title, day, done_day AS doneDay";
type Row = Omit<Todo, "done">;
const toTodo = (row: Row): Todo => ({ ...row, done: row.doneDay !== null });

export interface Todos {
  /** The list as it stood on `day`: what was open then, plus what was finished that day. */
  list(day: string): Todo[];
  /** Adds an open todo to `day`'s list. */
  add(title: string, day: string): Promise<Todo>;
  /** `day` is the day the todo counts as finished on. Null when no todo has that id. */
  setDone(id: string, done: boolean, day: string): Promise<Todo | null>;
  /** Hides the todo from every day; its row stays in the database. */
  remove(id: string): Promise<boolean>;
}

export interface TodosHost {
  today: () => string;
  changed: () => void;
  warn: (message: string) => void;
}

export async function createTodos(
  storage: BbPluginApi["storage"],
  host: TodosHost,
  migrations: string[] = MIGRATIONS,
): Promise<Todos> {
  const db = storage.database();
  const copies = join(storage.experimental_directory(), "copies");

  const hasTodos = () =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'todos'").get() !== undefined &&
    db.prepare("SELECT 1 FROM todos LIMIT 1").get() !== undefined;
  const existing = (prefix: string) =>
    existsSync(copies)
      ? readdirSync(copies)
          .filter((file) => file.startsWith(prefix) && file.endsWith(".db"))
          .sort()
      : [];
  /** Copies the database aside as `<name>.db`. A copy is a safety net, not a gate: false when it failed. */
  async function copy(name: string): Promise<boolean> {
    // A copy that stops halfway must not pass for a finished one.
    const partial = join(copies, `${name}.partial`);
    try {
      mkdirSync(copies, { recursive: true });
      await db.backup(partial);
      renameSync(partial, join(copies, `${name}.db`));
      return true;
    } catch (error) {
      host.warn(`could not copy the todo database (${name}): ${String(error)}`);
      try {
        rmSync(partial, { force: true });
      } catch {
        // The folder itself is unusable; the warning above says so.
      }
      return false;
    }
  }
  const prune = (prefix: string, keep: number) => {
    for (const file of existing(prefix).slice(0, -keep)) {
      // With the files SQLite leaves beside a copy that someone opened.
      for (const suffix of ["", "-wal", "-shm"]) rmSync(join(copies, file + suffix), { force: true });
    }
  };

  // This load may bring new code: keep what the old one left, before anything can change it.
  if (hasTodos()) {
    let applied = 0;
    try {
      applied = (db.prepare("SELECT count(*) AS n FROM _bb_migrations").get() as { n: number }).n;
    } catch {
      // No record of migrations: treat the shape as about to change.
    }
    // Before a change of shape, a copy that is never pruned.
    if (applied < migrations.length) await copy(`schema-${applied}`);
    const newest = existing("load-").at(-1);
    if (newest === undefined || newest < `load-${stamp(new Date(Date.now() - LOAD_COPY_EVERY_MS))}`) {
      if (await copy(`load-${stamp(new Date())}`)) prune("load-", LOAD_COPIES);
    }
  }
  storage.migrate(db, migrations);

  let copiedDay: string | null = null;
  let copying: Promise<unknown> = Promise.resolve();
  /** Before the first write of a day, keeps the list as the day before left it. */
  function beforeWrite(): Promise<unknown> {
    const day = host.today();
    if (copiedDay !== day) {
      copiedDay = day;
      copying =
        !hasTodos() || existsSync(join(copies, `daily-${day}.db`))
          ? Promise.resolve()
          : copy(`daily-${day}`).then((copied) => {
              if (copied) prune("daily-", DAILY_COPIES);
              // Not copied: the next write tries again.
              else if (copiedDay === day) copiedDay = null;
            });
    }
    return copying;
  }

  return {
    list: (day) =>
      (
        db
          .prepare(
            `SELECT ${COLUMNS} FROM todos
             WHERE removed_at IS NULL AND day <= ? AND (done_day IS NULL OR done_day >= ?)
             ORDER BY created_at, rowid`,
          )
          .all(day, day) as Row[]
      ).map(toTodo),
    add: async (title, day) => {
      await beforeWrite();
      const id = randomUUID();
      db.prepare("INSERT INTO todos (id, title, day, created_at) VALUES (?, ?, ?, ?)").run(id, title, day, Date.now());
      host.changed();
      return { id, title, done: false, day, doneDay: null };
    },
    setDone: async (id, done, day) => {
      await beforeWrite();
      // Never finished before the day it was added.
      const row = db
        .prepare(
          `UPDATE todos SET done_day = CASE WHEN ? THEN max(?, day) ELSE NULL END
           WHERE id = ? AND removed_at IS NULL RETURNING ${COLUMNS}`,
        )
        .get(done ? 1 : 0, day, id) as Row | undefined;
      if (row === undefined) return null;
      host.changed();
      return toTodo(row);
    },
    remove: async (id) => {
      await beforeWrite();
      // Marked, never deleted: the plugin has no statement that deletes a todo.
      const { changes } = db
        .prepare("UPDATE todos SET removed_at = ? WHERE id = ? AND removed_at IS NULL")
        .run(Date.now(), id);
      if (changes === 0) return false;
      host.changed();
      return true;
    },
  };
}
