import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { SAVED_REPORT_LIMIT, type SaveReportInput, type SavedVersion } from "./saved-contract.js";

/** The page without the theme block bb adds, so a theme switch is not a new version. `indexOf`: a regex is quadratic here. */
function withoutTheme(html: string): string {
  const start = html.indexOf('<style id="bb-theme">');
  const end = start === -1 ? -1 : html.indexOf("</style>", start);
  return end === -1 ? html : html.slice(0, start) + html.slice(end + "</style>".length);
}

const digestOf = (html: string) => createHash("sha256").update(withoutTheme(html)).digest("hex");

export function savedReports(bb: BbPluginApi) {
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    `CREATE TABLE saved_report (
      id INTEGER PRIMARY KEY,
      thread_id TEXT NOT NULL,
      source_key TEXT NOT NULL,
      title TEXT NOT NULL,
      message_seq INTEGER,
      version INTEGER NOT NULL,
      saved_at INTEGER NOT NULL,
      digest TEXT NOT NULL,
      html TEXT NOT NULL,
      UNIQUE(thread_id, source_key, version)
    );
    CREATE INDEX saved_report_thread_latest ON saved_report(thread_id, id DESC);`,
  ]);
  const columns = "id, source_key AS sourceKey, title, message_seq AS messageSeq, version, saved_at AS savedAt";
  const latest = db.prepare<[string, string], SavedVersion & { digest: string }>(
    `SELECT ${columns}, digest FROM saved_report
     WHERE thread_id = ? AND source_key = ? ORDER BY version DESC LIMIT 1`,
  );
  const append = db.prepare<{
    id: number; threadId: string; sourceKey: string; title: string; messageSeq: number | null;
    version: number; savedAt: number; digest: string; html: string;
  }>(`INSERT INTO saved_report
    (id, thread_id, source_key, title, message_seq, version, saved_at, digest, html)
    VALUES (@id, @threadId, @sourceKey, @title, @messageSeq, @version, @savedAt, @digest, @html)`);
  const list = db.prepare<[string], SavedVersion>(
    `SELECT ${columns} FROM saved_report WHERE thread_id = ? ORDER BY id DESC`,
  );
  const read = db.prepare<[string, number], SavedVersion & { html: string }>(
    `SELECT ${columns}, html FROM saved_report WHERE thread_id = ? AND id = ?`,
  );
  const remove = db.prepare<[string, number]>("DELETE FROM saved_report WHERE thread_id = ? AND id = ?");
  const newestId = db.prepare<[], { id: number }>("SELECT COALESCE(MAX(id), 0) AS id FROM saved_report");
  // SQLite would give the id of a removed newest row to the next one, and an open panel would mix the two up.
  let removedId = 0;
  const removeThread = db.prepare("DELETE FROM saved_report WHERE thread_id = ?");

  const save = db.transaction((input: SaveReportInput) => {
    if (Buffer.byteLength(input.html) > SAVED_REPORT_LIMIT) {
      throw new Error("The HTML preview exceeds the 20 MiB saved report limit.");
    }
    const digest = digestOf(input.html);
    const previous = latest.get(input.threadId, input.sourceKey);
    if (previous?.digest === digest) {
      const { digest: _digest, ...version } = previous;
      return { version, created: false };
    }

    const version = (previous?.version ?? 0) + 1;
    const savedAt = Date.now();
    const id = Math.max(newestId.get()!.id, removedId) + 1;
    append.run({ ...input, id, version, savedAt, digest });
    return {
      created: true,
      version: {
        id,
        sourceKey: input.sourceKey,
        title: input.title,
        messageSeq: input.messageSeq,
        version,
        savedAt,
      },
    };
  });

  bb.experimental_hooks.on("thread.delete_finalize", ({ threadId }) => {
    removeThread.run(threadId);
    return { action: "proceed" };
  });

  return {
    save,
    /** Compares with the newest version only, as `save` does. */
    find(threadId: string, sourceKey: string, html: string) {
      const newest = latest.get(threadId, sourceKey);
      if (!newest) return { version: null, older: false };
      const { digest, ...version } = newest;
      return digest === digestOf(html) ? { version, older: version.version > 1 } : { version: null, older: true };
    },
    remove(threadId: string, id: number) {
      const removed = remove.run(threadId, id).changes > 0;
      if (removed) removedId = Math.max(removedId, id);
      return { removed };
    },
    list: (threadId: string) => list.all(threadId),
    read(threadId: string, id: number) {
      const row = read.get(threadId, id);
      if (!row) throw new Error("Saved report version not found.");
      const { html, ...version } = row;
      return { html, version };
    },
  };
}
