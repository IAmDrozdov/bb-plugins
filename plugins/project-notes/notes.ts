// Project notes in the plugin's own database. See README, "How notes are stored".
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

// Append-only: the host rejects a shipped statement that changed, even in whitespace.
// A new shape is a new statement at the end.
const MIGRATIONS = [
  `CREATE TABLE notes (
  project_id TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT`,
];

/** Copies of the database kept: one per day with a write, and one per plugin load. */
export const DAILY_COPIES = 14;
export const LOAD_COPIES = 10;

export interface Notes {
  /** Note text by project id. */
  all(): Record<string, string>;
  save(projectId: string, body: string): Promise<void>;
}

export interface NotesHost {
  /** Local day, YYYY-MM-DD. */
  today: () => string;
  warn: (message: string) => void;
}

export async function createNotes(storage: BbPluginApi["storage"], host: NotesHost): Promise<Notes> {
  const db = storage.database();
  const copies = join(storage.experimental_directory(), "copies");

  /** Copies the database aside as `<prefix><name>.db` and keeps the newest `keep` of that prefix. */
  async function copy(prefix: string, name: string, keep: number): Promise<void> {
    const file = join(copies, `${prefix}${name}.db`);
    if (existsSync(file)) return;
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notes'").get();
    if (table === undefined || db.prepare("SELECT 1 FROM notes LIMIT 1").get() === undefined) return;
    mkdirSync(copies, { recursive: true });
    await db.backup(file);
    const old = readdirSync(copies)
      .filter((entry) => entry.startsWith(prefix))
      .sort()
      .slice(0, -keep);
    for (const entry of old) rmSync(join(copies, entry));
  }
  // A copy is a safety net, not a gate: a write goes on when the copy could not be made.
  const copySafely = (prefix: string, name: string, keep: number) =>
    copy(prefix, name, keep).catch((error: unknown) =>
      host.warn(`could not copy the notes database (${prefix}${name}): ${String(error)}`),
    );

  // This load may bring new code and a new shape: keep what the old one left.
  await copySafely("load-", new Date().toISOString().replace(/[:.]/g, "-"), LOAD_COPIES);
  storage.migrate(db, MIGRATIONS);

  let copiedDay: string | null = null;
  let copying: Promise<void> = Promise.resolve();
  /** Before the first write of a day, keeps the notes as the day before left them. */
  function beforeWrite(): Promise<void> {
    const day = host.today();
    if (copiedDay !== day) {
      copiedDay = day;
      copying = copySafely("daily-", day, DAILY_COPIES);
    }
    return copying;
  }

  return {
    all: () =>
      Object.fromEntries(
        (db.prepare("SELECT project_id AS id, body FROM notes").all() as { id: string; body: string }[]).map(
          ({ id, body }) => [id, body],
        ),
      ),
    save: async (projectId, body) => {
      await beforeWrite();
      db.prepare(
        `INSERT INTO notes (project_id, body, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (project_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
      ).run(projectId, body, Date.now());
    },
  };
}
