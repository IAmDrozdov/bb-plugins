// Token usage and limit estimate by day and session, kept in the plugin's database. See README, «Токены и лимиты».
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { dayDate, localDay, shiftDay } from "./day";
import type { LogFile } from "./host-contract";
import { providerSchema, SECOND, type HourUsage, type LimitReading, type Provider } from "./usage-parse";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

export const USAGE_DAYS = 14;
const HOUR_MS = 3_600_000;
const WEEK_MS = 7 * 24 * HOUR_MS;
/** Unread bytes per host call, so one call stays well within its timeout and a failure loses little. */
const BATCH_BYTES = 64 * 1024 * 1024;
const BATCH_FILES = 200;
/** Bump when the parser or the file list learns something new: the logs still on disk are read again from the start. */
const SCAN_VERSION = 5;
/** A reading this far into its week is trusted for weeks that have none. */
const MATURE_PERCENT = 10;

/** The calendar shows this many weeks, the current one included, as GitHub does. */
export const HEAT_WEEKS = 53;

/** What a view counts: one provider, or `all`, every provider that has a tab. */
export const scopeSchema = z.enum([...providerSchema.options, "all"]);
export type Scope = z.infer<typeof scopeSchema>;

const appSchema = z.enum(["bb", "Claude Code", "Codex"]);
export const usageViewSchema = z.object({
  provider: scopeSchema,
  today: z.string(),
  from: z.string(),
  to: z.string(),
  days: z.array(
    z.object({
      day: z.string(),
      tokens: z.number(),
      /** Estimated share of the weekly limit, in percent; null without a limit reading and for `all`. */
      pct: z.number().nullable(),
      sessions: z.array(
        z.object({
          id: z.string(),
          tokens: z.number(),
          pct: z.number().nullable(),
          /** Sessions behind the entry, its child threads included; counted as in the calendar. */
          count: z.number(),
        }),
      ),
    }),
  ),
  entities: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      short: z.string(),
      /** An id from `projects`. */
      project: z.string(),
      /** Where the session opens; null for a second account's session outside bb, which no app can resume. */
      app: appSchema.nullable(),
      threadId: z.string().nullable(),
      providerId: providerSchema,
      /** The id the app opens: a Claude desktop session id, else the provider's session id. */
      sessionId: z.string(),
    }),
  ),
  /** The projects of these days on all tabs, the biggest first and what ran outside bb last: the order gives the colors. */
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
  refreshedAt: z.number().nullable(),
  refreshing: z.object({ done: z.number(), total: z.number() }).nullable(),
  error: z.string().nullable(),
  /** The title of the second Claude Code account's tab; null while it is not set up. */
  second: z.string().nullable(),
});
export type UsageView = z.infer<typeof usageViewSchema>;
export const heatViewSchema = z.object({
  provider: scopeSchema,
  today: z.string(),
  /** Days with any usage, oldest first. */
  days: z.array(
    z.object({
      day: z.string(),
      tokens: z.number(),
      sessions: z.number(),
      /** Null while the day's logs were not read with the split yet. */
      detail: z.object({ read: z.number(), written: z.number(), messages: z.number() }).nullable(),
    }),
  ),
});
export type HeatView = z.infer<typeof heatViewSchema>;
export type UsageEntity = UsageView["entities"][number];

export interface ReadResult {
  path: string;
  reset: boolean;
  offset: number;
  size: number;
  mtimeMs: number;
  carry: string;
  hours: HourUsage[];
  limit: LimitReading | null;
  aiTitle: string | null;
  customTitle: string | null;
}
export interface ThreadInfo {
  id: string;
  projectId: string;
  title: string | null;
  parentThreadId: string | null;
  visibility: string;
  /** How bb made the thread: null, or «fork». */
  originKind: string | null;
  /** The plugin whose button made the thread. */
  originPluginId: string | null;
  providerId: string;
  updatedAt: number;
}
export interface ProjectInfo {
  id: string;
  name: string;
  /** Its folders. */
  paths: string[];
}
export interface SecondAccount {
  dir: string;
  title: string;
  providerId: string | null;
}
export interface UsageDeps {
  db: Database;
  kv: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
  host: {
    files(since: number, second: { dir: string; since: number } | null): Promise<LogFile[]>;
    read(
      files: { path: string; provider: Provider; sessionId: string; offset: number; carry: string }[],
      second: string | null,
    ): Promise<{
      files: ReadResult[];
      failed: { path: string; error: string }[];
    }>;
    names(): Promise<{
      claude: { sessionId: string; appSessionId: string; title: string }[];
      codex: { sessionId: string; title: string }[];
    }>;
  };
  /** Every bb thread, hidden and archived ones included. */
  threads(): Promise<ThreadInfo[]>;
  projects(): Promise<ProjectInfo[]>;
  /** The provider session ids a thread has run under. */
  identities(threadId: string): Promise<string[]>;
  /** The provider's all-models weekly window now; null when it reports none. */
  limit(provider: Provider): Promise<{ usedPercent: number; resetsAt: number } | null>;
  /**
   * The second Claude Code account, null while it is not set up: its config folder as typed, its tab's title
   * and the bb provider whose threads run under it. Throws when the setting is malformed.
   */
  second(): Promise<SecondAccount | null>;
  now(): number;
  changed(progress?: NonNullable<UsageView["refreshing"]>): void;
  warn(message: string): void;
}

export interface Usage {
  view(scope: Scope, to: string | null): Promise<UsageView>;
  /** Every day of the last HEAT_WEEKS weeks. */
  heat(scope: Scope): Promise<HeatView>;
  /** Starts a refresh unless one runs; progress and the end arrive through `changed`. False when one already ran. */
  refresh(): boolean;
  /** Resolves when the running refresh ends; for tests. */
  settled(): Promise<void>;
}

/** «TASK-107» when the title has a ticket key, else its first words. */
export function shortName(name: string): string {
  const key = /\b[A-Z][A-Z0-9]{1,9}-\d+\b/.exec(name)?.[0];
  if (key) return key;
  const clean = name.replace(/^\[bb\]\s*/, "").replace(/\s+/g, " ").trim();
  if (clean.length <= 16) return clean;
  let out = "";
  for (const word of clean.split(" ")) {
    const next = out ? `${out} ${word}` : word;
    if (next.length > 15) break;
    out = next;
  }
  return `${out || clean.slice(0, 14)}…`;
}

/** What ran in no bb project. */
export const OUTSIDE = "outside";
/** Claude Code names a session's log folder after its working folder, every other character than a letter or digit a dash. */
const folderName = (path: string) => path.replace(/[^A-Za-z0-9]/g, "-");
/** The project a log outside bb belongs to: run in the project's folder, or in a hidden one inside it (a worktree). */
export function projectOfLog(path: string, projects: ProjectInfo[]): string {
  const folder = /\/projects\/([^/]+)\//.exec(path)?.[1];
  if (folder === undefined) return OUTSIDE;
  let best = { id: OUTSIDE, length: 0 };
  for (const project of projects)
    for (const name of project.paths.map(folderName))
      if (name.length > best.length && (folder === name || folder.startsWith(`${name}--`))) best = { id: project.id, length: name.length };
  return best.id;
}

interface FileRow {
  path: string;
  size: number;
  mtime_ms: number;
  read_offset: number;
  carry: string;
}
interface SessionRow {
  provider: Provider;
  session_id: string;
  ai_title: string | null;
  custom_title: string | null;
  app_title: string | null;
  app_session_id: string | null;
  thread_id: string | null;
}
interface EntrySum {
  tokens: number;
  weighted: number;
  members: Set<string>;
}
interface LimitRow {
  observed_at: number;
  used_percent: number;
  resets_at: number;
  window_weighted: number;
}

export function createUsage(deps: UsageDeps): Usage {
  const { db } = deps;
  let running: Promise<void> | null = null;
  let progress: { done: number; total: number } | null = null;
  let lastError: string | null = null;

  const upsertFile = db.prepare(
    `INSERT INTO usage_files (path, provider, session_id, size, mtime_ms, read_offset, carry)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms,
       read_offset = excluded.read_offset, carry = excluded.carry`,
  );
  const addHour = db.prepare(
    `INSERT INTO usage_hours (path, hour, tokens, weighted) VALUES (?, ?, ?, ?)
     ON CONFLICT (path, hour) DO UPDATE SET tokens = tokens + excluded.tokens, weighted = weighted + excluded.weighted`,
  );
  const addDetail = db.prepare(
    `INSERT INTO usage_detail (path, hour, read_tokens, written_tokens, messages) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (path, hour) DO UPDATE SET read_tokens = read_tokens + excluded.read_tokens,
       written_tokens = written_tokens + excluded.written_tokens, messages = messages + excluded.messages`,
  );
  const ensureSession = db.prepare(
    "INSERT INTO usage_sessions (provider, session_id) VALUES (?, ?) ON CONFLICT (provider, session_id) DO NOTHING",
  );
  const setAiTitle = db.prepare("UPDATE usage_sessions SET ai_title = ? WHERE provider = ? AND session_id = ?");
  const setCustomTitle = db.prepare("UPDATE usage_sessions SET custom_title = ? WHERE provider = ? AND session_id = ?");

  const storedOffset = db.prepare("SELECT read_offset FROM usage_files WHERE path = ?");
  const dropHours = db.prepare("DELETE FROM usage_hours WHERE path = ?");
  const dropDetail = db.prepare("DELETE FROM usage_detail WHERE path = ?");
  const codexCopies = db.prepare("SELECT path FROM usage_files WHERE provider = 'codex' AND session_id = ? AND path <> ?");
  const dropFile = db.prepare("DELETE FROM usage_files WHERE path = ?");
  /** Codex moves a session's log when it is archived; the row of the old place would count it twice. */
  function dropMoved(file: LogFile) {
    const name = file.path.slice(file.path.lastIndexOf("/"));
    for (const { path } of codexCopies.all(file.sessionId, file.path) as { path: string }[]) {
      if (!path.endsWith(name)) continue;
      for (const drop of [dropHours, dropDetail, dropFile]) drop.run(path);
    }
  }
  /** Offsets as stored when the batch was sent; a row that moved since was saved by another refresh. */
  const save = db.transaction((files: LogFile[], sent: Map<string, number | null>, results: ReadResult[]) => {
    for (const result of results) {
      const file = files.find((candidate) => candidate.path === result.path);
      if (file === undefined) continue;
      const now = (storedOffset.get(result.path) as { read_offset: number } | undefined)?.read_offset ?? null;
      if (now !== sent.get(result.path)) continue;
      // Read from the start: its old counts, if any, are replaced.
      if (result.reset || now === null || now < 0) {
        dropHours.run(result.path);
        dropDetail.run(result.path);
      }
      for (const hour of result.hours) {
        if (hour.tokens > 0 || hour.weighted > 0) addHour.run(result.path, hour.hour, Math.round(hour.tokens), hour.weighted);
        addDetail.run(result.path, hour.hour, Math.round(hour.read), Math.round(hour.written), hour.messages);
      }
      upsertFile.run(result.path, file.provider, file.sessionId, result.size, result.mtimeMs, result.offset, result.carry);
      if (file.provider === "codex") dropMoved(file);
      ensureSession.run(file.provider, file.sessionId);
      if (result.aiTitle !== null) setAiTitle.run(result.aiTitle, file.provider, file.sessionId);
      if (result.customTitle !== null) setCustomTitle.run(result.customTitle, file.provider, file.sessionId);
    }
  });

  async function readLogs(started: number, second: SecondAccount | null) {
    const version = ((await deps.kv.get("usage.scanVersion")) as number | undefined) ?? 0;
    const rescan = version < SCAN_VERSION;
    const since = rescan ? 0 : (((await deps.kv.get("usage.scannedSince")) as number | undefined) ?? 0);
    // A folder set up since the last full listing has older logs to read too.
    const listed = (await deps.kv.get("usage.secondDir")) === second?.dir;
    const files = await deps.host.files(since, second && { dir: second.dir, since: listed ? since : 0 });
    if (rescan && (await deps.kv.get("usage.rescanMarked")) !== SCAN_VERSION) {
      // Offset -1 marks a file to read again from the start; its counts stay until that read replaces them,
      // and a refresh that fails halfway resumes with the files still marked.
      const mark = db.prepare("UPDATE usage_files SET read_offset = -1 WHERE path = ?");
      db.transaction(() => {
        for (const file of files) mark.run(file.path);
      })();
      await deps.kv.set("usage.rescanMarked", SCAN_VERSION);
    }
    const known = new Map(
      (db.prepare("SELECT path, size, mtime_ms, read_offset, carry FROM usage_files").all() as FileRow[]).map((row) => [
        row.path,
        row,
      ]),
    );
    const pending = files.filter((file) => {
      const row = known.get(file.path);
      return row === undefined || row.read_offset < 0 || row.size !== file.size || row.mtime_ms !== file.mtimeMs;
    });
    const offsetOf = (file: LogFile) => Math.max(0, known.get(file.path)?.read_offset ?? 0);
    const unread = (file: LogFile) => Math.max(0, file.size - offsetOf(file));
    // The latest Codex reading of each weekly window found in the logs.
    const readings = new Map<number, LimitReading>();
    let unreadable = 0;
    progress = { done: 0, total: pending.reduce((sum, file) => sum + unread(file), 0) };
    deps.changed(progress);
    for (let start = 0; start < pending.length; ) {
      const batch: LogFile[] = [];
      let bytes = 0;
      while (start < pending.length && batch.length < BATCH_FILES && (batch.length === 0 || bytes < BATCH_BYTES)) {
        const file = pending[start++] as LogFile;
        batch.push(file);
        bytes += unread(file);
      }
      const sent = new Map(batch.map((file) => [file.path, known.get(file.path)?.read_offset ?? null]));
      const { files: results, failed } = await deps.host.read(
        batch.map((file) => ({
          path: file.path,
          provider: file.provider,
          sessionId: file.sessionId,
          offset: offsetOf(file),
          carry: offsetOf(file) > 0 ? (known.get(file.path)?.carry ?? "{}") : "{}",
        })),
        second?.dir ?? null,
      );
      save(batch, sent, results);
      for (const { path, error } of failed) deps.warn(`could not read ${path}: ${error}`);
      unreadable += failed.length;
      for (const { limit } of results) {
        const seen = limit === null ? undefined : readings.get(limit.resetsAt);
        if (limit !== null && (seen === undefined || seen.at < limit.at)) readings.set(limit.resetsAt, limit);
      }
      progress = { done: progress.done + bytes, total: progress.total };
      deps.changed(progress);
    }
    for (const reading of readings.values()) addLimit("codex", reading.at, reading.usedPercent, reading.resetsAt);
    if (rescan) reweighLimits();
    // A file that could not be read keeps the listing where it was, so the next refresh tries it again.
    if (unreadable > 0) return;
    // Files changed while this refresh ran are listed again next time.
    await deps.kv.set("usage.scannedSince", started - HOUR_MS);
    await deps.kv.set("usage.scanVersion", SCAN_VERSION);
    await deps.kv.set("usage.secondDir", second?.dir ?? null);
  }

  async function readNames() {
    const names = await deps.host.names();
    const desktop = db.prepare(
      `INSERT INTO usage_sessions (provider, session_id, app_title, app_session_id) VALUES ('claude-code', ?, ?, ?)
       ON CONFLICT (provider, session_id) DO UPDATE SET app_title = excluded.app_title, app_session_id = excluded.app_session_id`,
    );
    const codex = db.prepare(
      `INSERT INTO usage_sessions (provider, session_id, app_title) VALUES ('codex', ?, ?)
       ON CONFLICT (provider, session_id) DO UPDATE SET app_title = excluded.app_title`,
    );
    db.transaction(() => {
      for (const row of names.claude) desktop.run(row.sessionId, row.title || null, row.appSessionId);
      for (const row of names.codex) codex.run(row.sessionId, row.title);
    })();
  }

  async function mapThreads(started: number, second: SecondAccount | null) {
    const mappedAt = ((await deps.kv.get("usage.threadsMappedAt")) as number | undefined) ?? 0;
    // Threads of a provider named since the last mapping are mapped however old they are.
    const secondId = second?.providerId ?? null;
    const remap = secondId !== null && (await deps.kv.get("usage.secondProvider")) !== secondId;
    const link = db.prepare(
      `INSERT INTO usage_sessions (provider, session_id, thread_id) VALUES (?, ?, ?)
       ON CONFLICT (provider, session_id) DO UPDATE SET thread_id = excluded.thread_id`,
    );
    for (const thread of await deps.threads()) {
      const provider: Provider | null =
        thread.providerId === "claude-code" || thread.providerId === "codex"
          ? thread.providerId
          : thread.providerId === secondId
            ? SECOND
            : null;
      if (provider === null || (thread.updatedAt < mappedAt && !(remap && provider === SECOND))) continue;
      const ids = await deps.identities(thread.id);
      for (const id of ids) link.run(provider, id.toLowerCase(), thread.id);
    }
    await deps.kv.set("usage.threadsMappedAt", started - HOUR_MS);
    await deps.kv.set("usage.secondProvider", secondId);
  }

  async function readLimits(started: number, second: SecondAccount | null) {
    for (const provider of providerSchema.options) {
      if (provider === SECOND && second?.providerId == null) continue;
      let window: { usedPercent: number; resetsAt: number } | null;
      try {
        window = await deps.limit(provider);
      } catch (error) {
        deps.warn(`could not read the ${provider} limit: ${String(error)}`);
        continue;
      }
      if (window !== null) addLimit(provider, started, window.usedPercent, window.resetsAt);
    }
  }

  function addLimit(provider: Provider, at: number, usedPercent: number, resetsAt: number) {
    const weighted = windowWeighted(provider, resetsAt - WEEK_MS, at);
    db.prepare(
      `INSERT INTO usage_limits (provider, observed_at, used_percent, resets_at, window_weighted) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (provider, observed_at) DO NOTHING`,
    ).run(provider, at, usedPercent, resetsAt, weighted);
  }

  /** Readings stored before a rescan divide by the old parser's weights; count them again. */
  function reweighLimits() {
    const rows = db.prepare("SELECT provider, observed_at, resets_at FROM usage_limits").all() as {
      provider: Provider;
      observed_at: number;
      resets_at: number;
    }[];
    const set = db.prepare("UPDATE usage_limits SET window_weighted = ? WHERE provider = ? AND observed_at = ?");
    db.transaction(() => {
      for (const row of rows)
        set.run(windowWeighted(row.provider, row.resets_at - WEEK_MS, row.observed_at), row.provider, row.observed_at);
    })();
  }

  function windowWeighted(provider: Provider, start: number, end: number): number {
    const row = db
      .prepare(
        `SELECT COALESCE(SUM(h.weighted), 0) AS w FROM usage_hours h JOIN usage_files f ON f.path = h.path
         WHERE f.provider = ? AND h.hour >= ? AND h.hour <= ?`,
      )
      .get(provider, Math.floor(start / HOUR_MS), Math.floor(end / HOUR_MS)) as { w: number };
    return row.w;
  }

  function refresh(): boolean {
    if (running !== null) return false;
    const started = deps.now();
    lastError = null;
    running = (async () => {
      try {
        const second = await deps.second();
        await readLogs(started, second);
        await readNames().catch((error: unknown) => deps.warn(`could not read session names: ${String(error)}`));
        await mapThreads(started, second).catch((error: unknown) => deps.warn(`could not map bb threads: ${String(error)}`));
        await readLimits(started, second);
        await deps.kv.set("usage.refreshedAt", started);
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        deps.warn(`usage refresh failed: ${lastError}`);
      } finally {
        progress = null;
        running = null;
        deps.changed();
      }
    })();
    return true;
  }

  /** Percent of the weekly limit per weighted token, from the reading of the week that holds `at`. */
  function rateAt(provider: Provider, at: number): number | null {
    const rows = (
      db
        .prepare(
          `SELECT observed_at, used_percent, resets_at, window_weighted FROM usage_limits
           WHERE provider = ? AND used_percent >= 1 AND window_weighted > 0 ORDER BY observed_at`,
        )
        .all(provider) as LimitRow[]
    ).map((row) => ({ ...row, rate: row.used_percent / row.window_weighted }));
    const holding = rows.filter((row) => row.resets_at - WEEK_MS <= at && at < row.resets_at);
    if (holding.length > 0) return (holding[holding.length - 1] as (typeof rows)[number]).rate;
    // Another week's rate only from a reading with enough usage behind it; a fresh window is noise.
    const settled = rows.filter((row) => row.used_percent >= MATURE_PERCENT);
    if (settled.length === 0) return null;
    const mid = (row: LimitRow) => Math.abs(row.resets_at - WEEK_MS / 2 - at);
    return settled.reduce((best, row) => (mid(row) < mid(best) ? row : best)).rate;
  }

  const threadCache: { at: number; threads: Promise<Map<string, ThreadInfo>> | null } = { at: 0, threads: null };
  function threadsById(): Promise<Map<string, ThreadInfo>> {
    if (threadCache.threads === null || deps.now() - threadCache.at > 60_000) {
      threadCache.at = deps.now();
      threadCache.threads = deps.threads().then(
        (list) => new Map(list.map((thread) => [thread.id, thread])),
        (error: unknown) => {
          deps.warn(`could not list threads: ${String(error)}`);
          threadCache.threads = null;
          return new Map<string, ThreadInfo>();
        },
      );
    }
    return threadCache.threads;
  }

  const projectCache: { at: number; projects: Promise<ProjectInfo[]> | null } = { at: 0, projects: null };
  function projectList(): Promise<ProjectInfo[]> {
    if (projectCache.projects === null || deps.now() - projectCache.at > 60_000) {
      projectCache.at = deps.now();
      projectCache.projects = deps.projects().catch((error: unknown) => {
        deps.warn(`could not list projects: ${String(error)}`);
        projectCache.projects = null;
        return [];
      });
    }
    return projectCache.projects;
  }

  /** The thread at the top of a family: the work a child thread was part of. */
  function rootOf(thread: ThreadInfo, threads: Map<string, ThreadInfo>): ThreadInfo {
    let root = thread;
    for (let hops = 0; root.parentThreadId && hops < 20; hops++) {
      const parent = threads.get(root.parentThreadId);
      if (parent === undefined) break;
      root = parent;
    }
    return root;
  }

  /** The bb thread a session counts toward; a hidden worker counts toward the thread that started it. */
  function threadOf(row: { thread_id: string | null } | undefined, threads: Map<string, ThreadInfo>): ThreadInfo | undefined {
    let thread = row?.thread_id ? threads.get(row.thread_id) : undefined;
    for (let hops = 0; thread && thread.visibility === "hidden" && thread.parentThreadId && hops < 5; hops++) {
      const parent = threads.get(thread.parentThreadId);
      if (parent === undefined) break;
      thread = parent;
    }
    return thread;
  }

  /** An agent wrote the first prompt of a hidden thread, and of a child the user made neither by a button nor as a fork. */
  const promptedByAgent = (thread: ThreadInfo) =>
    thread.visibility === "hidden" ||
    (thread.parentThreadId !== null && thread.originPluginId === null && thread.originKind !== "fork");

  /** The providers a scope counts; a second account without its setting has no tab, so `all` leaves it out too. */
  const providersIn = (scope: Scope, second: SecondAccount | null): Provider[] =>
    scope === "all" ? providerSchema.options.filter((provider) => provider !== SECOND || second !== null) : [scope];
  // A malformed setting shows as the refresh's error, not as a broken block.
  const secondOrNull = () => deps.second().catch(() => null);
  const marks = (values: unknown[]) => values.map(() => "?").join(", ");

  async function heat(scope: Scope): Promise<HeatView> {
    const providers = providersIn(scope, await secondOrNull());
    const today = localDay(new Date(deps.now()));
    const monday = shiftDay(today, -((dayDate(today).getDay() + 6) % 7));
    const start = Math.floor(dayDate(shiftDay(monday, -7 * (HEAT_WEEKS - 1))).getTime() / HOUR_MS);
    // Hours from either table: a message can fall into an hour with no reply.
    const rows = db
      .prepare(
        `SELECT f.session_id AS session, s.thread_id AS thread_id, u.hour AS hour, SUM(u.tokens) AS tokens,
                SUM(u.read_tokens) AS read, SUM(u.written_tokens) AS written, SUM(u.messages) AS messages
         FROM (SELECT path, hour, tokens, 0 AS read_tokens, 0 AS written_tokens, 0 AS messages FROM usage_hours
               UNION ALL SELECT path, hour, 0, read_tokens, written_tokens, messages FROM usage_detail) u
         JOIN usage_files f ON f.path = u.path
         LEFT JOIN usage_sessions s ON s.provider = f.provider AND s.session_id = f.session_id
         WHERE f.provider IN (${marks(providers)}) AND u.hour >= ? GROUP BY f.provider, f.session_id, u.hour`,
      )
      .all(...providers, start) as {
      session: string;
      thread_id: string | null;
      hour: number;
      tokens: number;
      read: number;
      written: number;
      messages: number;
    }[];
    const threads = await threadsById();
    /** The hour of the first message of each thread an agent started. */
    const firstHour = new Map<string, number>();
    const days = new Map<string, { tokens: number; read: number; written: number; messages: number; sessions: Set<string> }>();
    for (const row of rows) {
      const day = localDay(new Date(row.hour * HOUR_MS));
      const sum = days.get(day) ?? { tokens: 0, read: 0, written: 0, messages: 0, sessions: new Set<string>() };
      sum.tokens += row.tokens;
      sum.read += row.read;
      sum.written += row.written;
      sum.messages += row.messages;
      if (row.tokens > 0) sum.sessions.add(threadOf(row, threads)?.id ?? row.session);
      days.set(day, sum);
      const thread = row.messages > 0 && row.thread_id ? threads.get(row.thread_id) : undefined;
      if (thread && promptedByAgent(thread)) firstHour.set(thread.id, Math.min(firstHour.get(thread.id) ?? row.hour, row.hour));
    }
    for (const hour of firstHour.values()) {
      const sum = days.get(localDay(new Date(hour * HOUR_MS)));
      if (sum) sum.messages -= 1;
    }
    return {
      provider: scope,
      today,
      days: [...days]
        .filter(([, sum]) => sum.tokens > 0 || sum.messages > 0)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([day, { tokens, read, written, messages, sessions }]) => ({
          day,
          tokens,
          sessions: sessions.size,
          // Rounding by file and hour moves the sum by a few tokens; a file not read yet moves it by far more.
          detail: read + written >= tokens * 0.999 ? { read, written, messages } : null,
        })),
    };
  }

  async function view(scope: Scope, to: string | null): Promise<UsageView> {
    const second = await secondOrNull();
    const providers = providersIn(scope, second);
    const today = localDay(new Date(deps.now()));
    const last = to === null || to > today ? today : to;
    const from = shiftDay(last, -(USAGE_DAYS - 1));
    const start = dayDate(from).getTime();
    const end = dayDate(shiftDay(last, 1)).getTime();
    const rows = db
      .prepare(
        `SELECT f.provider AS provider, f.session_id AS session, h.hour AS hour, MIN(f.path) AS path,
                SUM(h.tokens) AS tokens, SUM(h.weighted) AS weighted
         FROM usage_hours h JOIN usage_files f ON f.path = h.path
         WHERE f.provider IN (${marks(providers)}) AND h.hour >= ? AND h.hour < ?
         GROUP BY f.provider, f.session_id, h.hour`,
      )
      .all(...providers, Math.floor(start / HOUR_MS), Math.ceil(end / HOUR_MS)) as {
      provider: Provider;
      session: string;
      path: string;
      hour: number;
      tokens: number;
      weighted: number;
    }[];

    const sessions = new Map(
      (
        db.prepare(`SELECT * FROM usage_sessions WHERE provider IN (${marks(providers)})`).all(...providers) as SessionRow[]
      ).map((row) => [`${row.provider}:${row.session_id}`, row]),
    );
    const [threads, known] = await Promise.all([threadsById(), projectList()]);
    const names = new Map(known.map((project) => [project.id, project.name]));
    const projectOf = (thread: ThreadInfo | undefined, path: string) => {
      const id = thread ? rootOf(thread, threads).projectId : projectOfLog(path, known);
      return names.has(id) ? id : OUTSIDE;
    };
    const entities = new Map<string, UsageEntity>();
    /** The entry a session counts toward, and the session itself as the calendar counts it. */
    const entityOf = (provider: Provider, sessionId: string, path: string): { id: string; member: string } => {
      const row = sessions.get(`${provider}:${sessionId}`);
      const own = row?.custom_title ?? row?.app_title ?? row?.ai_title ?? null;
      const counted = threadOf(row, threads);
      const thread = counted && rootOf(counted, threads);
      const id = thread ? `thread:${thread.id}` : `session:${sessionId}`;
      if (!entities.has(id)) {
        const name = (thread?.title ?? own ?? "Сессия без названия").replace(/\s+/g, " ").trim();
        entities.set(id, {
          id,
          name,
          short: shortName(name),
          project: projectOf(thread, path),
          app: thread ? "bb" : provider === "codex" ? "Codex" : provider === "claude-code" ? "Claude Code" : null,
          threadId: thread?.id ?? null,
          providerId: provider,
          sessionId: row?.app_session_id ?? sessionId,
        });
      }
      return { id, member: counted?.id ?? sessionId };
    };

    // All providers, so a project's color does not depend on the tab.
    const all = providersIn("all", second);
    const totals = new Map<string, number>();
    for (const row of db
      .prepare(
        `SELECT MIN(f.path) AS path, s.thread_id AS thread_id, SUM(h.tokens) AS tokens
         FROM usage_hours h JOIN usage_files f ON f.path = h.path
         LEFT JOIN usage_sessions s ON s.provider = f.provider AND s.session_id = f.session_id
         WHERE f.provider IN (${marks(all)}) AND h.hour >= ? AND h.hour < ?
         GROUP BY f.provider, f.session_id`,
      )
      .all(...all, Math.floor(start / HOUR_MS), Math.ceil(end / HOUR_MS)) as { path: string; thread_id: string | null; tokens: number }[]) {
      const id = projectOf(threadOf(row, threads), row.path);
      totals.set(id, (totals.get(id) ?? 0) + row.tokens);
    }
    const projects = [...totals]
      .sort((a, b) => Number(a[0] === OUTSIDE) - Number(b[0] === OUTSIDE) || b[1] - a[1])
      .map(([id]) => ({ id, name: names.get(id) ?? "Вне bb" }));

    const rate = new Map<string, number | null>();
    const days = new Map<string, Map<string, EntrySum>>();
    for (const row of rows) {
      const day = localDay(new Date(row.hour * HOUR_MS));
      // Each provider has a weekly limit of its own, so a share of several has no meaning.
      if (!rate.has(day)) rate.set(day, scope === "all" ? null : rateAt(scope, dayDate(day).getTime() + 12 * HOUR_MS));
      const byEntity = days.get(day) ?? new Map<string, EntrySum>();
      const { id, member } = entityOf(row.provider, row.session, row.path);
      const sum = byEntity.get(id) ?? { tokens: 0, weighted: 0, members: new Set<string>() };
      if (row.tokens > 0) sum.members.add(member);
      sum.tokens += row.tokens;
      sum.weighted += row.weighted;
      byEntity.set(id, sum);
      days.set(day, byEntity);
    }

    const list: UsageView["days"] = [];
    for (let day = from; day <= last; day = shiftDay(day, 1)) {
      const byEntity = days.get(day) ?? new Map<string, EntrySum>();
      const dayRate = rate.get(day) ?? null;
      const daySessions = [...byEntity]
        .map(([id, sum]) => ({ id, tokens: sum.tokens, pct: dayRate === null ? null : sum.weighted * dayRate, count: sum.members.size }))
        .filter((session) => session.tokens > 0)
        .sort((a, b) => b.tokens - a.tokens);
      list.push({
        day,
        tokens: daySessions.reduce((sum, session) => sum + session.tokens, 0),
        pct: dayRate === null ? null : daySessions.reduce((sum, session) => sum + (session.pct ?? 0), 0),
        sessions: daySessions,
      });
    }

    return {
      provider: scope,
      today,
      from,
      to: last,
      days: list,
      entities: [...entities.values()],
      projects,
      refreshedAt: ((await deps.kv.get("usage.refreshedAt")) as number | undefined) ?? null,
      refreshing: running === null ? null : (progress ?? { done: 0, total: 0 }),
      error: lastError,
      second: second?.title ?? null,
    };
  }

  return {
    view,
    heat,
    refresh,
    settled: () => running ?? Promise.resolve(),
  };
}
