// The state folder: bounded, read-only access to the engine's records, with summaries kept in memory.
import { constants } from "node:fs";
import { open, readdir, realpath, stat, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  damagedFix,
  ID_PATTERN,
  isMoving,
  parseFix,
  parseRun,
  isStalled,
  runState,
  splitDiff,
  summarizeFix,
  summarizeRun,
  type FixDetail,
  type FixSummary,
  type RunDetail,
  type RunSummary,
} from "./model";

export const LIMITS = { record: 8 * 1024 * 1024, log: 256 * 1024, diff: 512 * 1024, diffFiles: 50, fixes: 2000, runs: 400 };

/** A setting's path as an absolute one, `~` expanded. */
export function expandHome(path: string): string {
  const trimmed = path.trim();
  return resolve(trimmed === "~" ? homedir() : trimmed.startsWith("~/") ? join(homedir(), trimmed.slice(2)) : trimmed);
}

const code = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;
const isGone = (error: unknown) => code(error) === "ENOENT" || code(error) === "ENOTDIR";

/** Opens a plain file; a link, a pipe or a device in its place is refused. */
async function openPlain(file: string): Promise<{ handle: FileHandle; size: number; mtimeMs: number }> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("not a regular file");
    return { handle, size: info.size, mtimeMs: info.mtimeMs };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function readRange(handle: FileHandle, start: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const { bytesRead } = await handle.read(buffer, read, length - read, start + read);
    if (bytesRead === 0) break;
    read += bytesRead;
  }
  return buffer.subarray(0, read);
}

const SHARED_MS = 400;

export type Read<T> = { status: "ok"; value: T } | { status: "missing" } | { status: "damaged"; message: string };
/** A file that the system did not give may be readable the next moment. */
type Damaged = { status: "damaged"; message: string; passing?: boolean };

async function readJson(file: string): Promise<Exclude<Read<{ raw: unknown; mtimeMs: number }>, { status: "damaged" }> | Damaged> {
  try {
    const { handle, size, mtimeMs } = await openPlain(file);
    try {
      if (size > LIMITS.record) return { status: "damaged", message: `Файл слишком большой: ${Math.round(size / 1024 / 1024)} МБ.` };
      const content = (await readRange(handle, 0, size)).toString("utf8");
      return { status: "ok", value: { raw: JSON.parse(content) as unknown, mtimeMs } };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (isGone(error)) return { status: "missing" };
    if (error instanceof SyntaxError) return { status: "damaged", message: "В файле записи не JSON." };
    return { status: "damaged", message: `Файл записи не читается: ${code(error) ?? "это не обычный файл"}.`, passing: true };
  }
}

interface Cached<T> {
  /** Empty for a summary that must be read again. */
  stamp: string;
  summary: T;
}

export interface Snapshot {
  folder: string;
  /** Newest first, without the records that cannot be read. */
  runs: RunSummary[];
  fixes: FixSummary[];
  /** Why the folder cannot be read; null also when it does not exist yet. */
  error: string | null;
  exists: boolean;
}

export interface StoreDeps {
  /** Null until the setting names it. */
  folder: () => Promise<string | null>;
  now: () => number;
  /** Tags of the reads that a change on disk made old. */
  changed: (tags: string[]) => void;
}

export type Store = ReturnType<typeof createStore>;

export function createStore(deps: StoreDeps) {
  let runCache = new Map<string, Cached<RunSummary | null>>();
  let fixCache = new Map<string, Cached<FixSummary>>();
  /** What the last scan saw, by tag, to tell what changed since. */
  let seen: Map<string, string> | null = null;
  let last: Snapshot | null = null;
  let scanning: Promise<Snapshot> | null = null;
  let queued: Promise<Snapshot> | null = null;
  let scannedAt = -Infinity;

  /** Record names in a folder with the stamp of each file. A name that could not be an id is not a record. */
  async function records(folder: string, max: number): Promise<{ id: string; file: string; stamp: string; mtimeMs: number }[]> {
    let names: string[];
    try {
      names = await readdir(folder);
    } catch (error) {
      if (isGone(error)) return [];
      throw error;
    }
    const ids = names
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -".json".length))
      .filter((id) => ID_PATTERN.test(id))
      .sort()
      .reverse()
      .slice(0, max);
    const found = await Promise.all(
      ids.map(async (id) => {
        const file = join(folder, `${id}.json`);
        const info = await stat(file).catch(() => null);
        return info === null ? null : { id, file, stamp: `${info.mtimeMs}:${info.size}:${info.ino}`, mtimeMs: info.mtimeMs };
      }),
    );
    return found.filter((entry) => entry !== null);
  }

  async function summaries<T>(
    entries: Awaited<ReturnType<typeof records>>,
    cache: Map<string, Cached<T>>,
    read: (id: string, file: string) => Promise<{ summary: T; passing?: boolean | undefined } | undefined>,
  ): Promise<Map<string, Cached<T>>> {
    const next = new Map<string, Cached<T>>();
    for (const { id, file, stamp } of entries) {
      const known = cache.get(id);
      if (known?.stamp === stamp) next.set(id, known);
      else {
        // One file at a time: bb's server shares this thread.
        const found = await read(id, file);
        if (found !== undefined) next.set(id, { stamp: found.passing ? "" : stamp, summary: found.summary });
      }
    }
    return next;
  }

  async function scan(): Promise<Snapshot> {
    const folder = await deps.folder();
    if (folder === null) {
      const nothing: Snapshot = { folder: "", runs: [], fixes: [], error: null, exists: false };
      report(nothing, "", new Map());
      return nothing;
    }
    if (last !== null && last.folder !== folder) {
      runCache = new Map();
      fixCache = new Map();
    }
    const now = deps.now();
    try {
      const exists = await stat(folder).then(
        (info) => info.isDirectory(),
        (error: unknown) => {
          if (isGone(error)) return false;
          throw error;
        },
      );
      const [runFiles, fixFiles, config] = await Promise.all([
        records(join(folder, "runs"), LIMITS.runs),
        records(join(folder, "fixes"), LIMITS.fixes),
        stat(join(folder, "config.json")).catch(() => null),
      ]);
      runCache = await summaries<RunSummary | null>(runFiles, runCache, async (id, file) => {
        const read = await readJson(file);
        if (read.status === "missing") return undefined;
        if (read.status === "damaged") return { summary: null, passing: read.passing };
        const run = parseRun(id, read.value.raw, now);
        return { summary: run === null ? null : summarizeRun(run) };
      });
      fixCache = await summaries<FixSummary>(fixFiles, fixCache, async (id, file) => {
        const read = await readJson(file);
        if (read.status === "missing") return undefined;
        if (read.status === "damaged") return { summary: damagedFix(id), passing: read.passing };
        const fix = parseFix(id, read.value.raw, read.value.mtimeMs, now);
        return { summary: fix === null ? damagedFix(id) : summarizeFix(fix) };
      });
      // A running audit dies by the clock, without a change on disk.
      const runs = [...runCache.values()].flatMap(({ summary }) =>
        summary === null ? [] : summary.state === "running" ? { ...summary, state: runState({ status: "running", startedAt: summary.startedAt }, now) } : summary,
      );
      const fixes = [...fixCache.values()].map(({ summary }) => ({ ...summary, stalled: isStalled(summary, now) }));
      const logs = await logStamps(folder, fixes);
      const snapshot: Snapshot = { folder, runs, fixes, error: null, exists };
      report(snapshot, config === null ? "" : `${config.mtimeMs}:${config.size}:${config.ino}`, logs);
      return snapshot;
    } catch (error) {
      const snapshot: Snapshot = { folder, runs: [], fixes: [], error: `Папка состояния не читается: ${code(error) ?? String(error)}.`, exists: true };
      report(snapshot, "", new Map());
      return snapshot;
    }
  }

  /** Logs of the fixes that move now, so an open log follows its step. */
  async function logStamps(folder: string, fixes: FixSummary[]): Promise<Map<string, string>> {
    const stamps = new Map<string, string>();
    for (const fix of fixes.filter(isMoving)) {
      const read = await readFix(folder, fix.id);
      if (read.status !== "ok") continue;
      const sizes = await Promise.all(
        read.value.fix.steps.map(async ({ log }) =>
          log === null ? "" : String(await stat(join(folder, "logs", log)).then((info) => info.size, () => "")),
        ),
      );
      stamps.set(fix.id, sizes.join(","));
    }
    return stamps;
  }

  function report(snapshot: Snapshot, config: string, logs: Map<string, string>) {
    const next = new Map<string, string>([["config", `${snapshot.folder}|${config}`]]);
    for (const run of snapshot.runs) next.set(`run:${run.id}`, `${runCache.get(run.id)?.stamp ?? ""}|${run.state}`);
    for (const fix of snapshot.fixes) next.set(`fix:${fix.id}`, `${fixCache.get(fix.id)?.stamp ?? ""}|${fix.stalled}`);
    for (const [id, stamp] of logs) next.set(`log:${id}`, stamp);
    const before = seen;
    seen = next;
    last = snapshot;
    if (before === null) return;
    const tags = new Set<string>();
    for (const key of new Set([...before.keys(), ...next.keys()])) {
      if (before.get(key) === next.get(key)) continue;
      tags.add(key);
      if (key.startsWith("run:") || key.startsWith("fix:")) tags.add("runs");
      // An open audit shows the state of its fixes.
      const fix = snapshot.fixes.find((each) => `fix:${each.id}` === key);
      if (fix !== undefined) for (const run of snapshot.runs) if (belongs(fix, run)) tags.add(`run:${run.id}`);
    }
    if (tags.size > 0) deps.changed([...tags]);
  }

  async function readFix(folder: string, id: string): Promise<Read<{ fix: FixDetail; diff: string }>> {
    const read = await readJson(join(folder, "fixes", `${id}.json`));
    if (read.status !== "ok") return read;
    const fix = parseFix(id, read.value.raw, read.value.mtimeMs, deps.now());
    if (fix === null) return { status: "damaged", message: "Это не запись исправления." };
    const diff = fix.hasDiff ? ((read.value.raw as { diff: string }).diff) : "";
    return { status: "ok", value: { fix, diff } };
  }

  const checked = (id: string) => {
    if (!ID_PATTERN.test(id)) throw new Error("not an id");
    return id;
  };
  /** Reads from the folder of records, or finds nothing while there is none. */
  async function inFolder<T>(nothing: T, read: (folder: string) => Promise<T>): Promise<T> {
    const folder = await deps.folder();
    return folder === null ? nothing : read(folder);
  }
  const missing = { status: "missing" } as const;

  /** A call during a scan waits for the next one, so it sees what happened before it. */
  function refresh(): Promise<Snapshot> {
    const begin = () =>
      (scanning = scan().finally(() => {
        scanning = null;
        scannedAt = performance.now();
      }));
    if (scanning === null) return begin();
    const next = () => {
      queued = null;
      // A scan that began meanwhile began after this call, so it serves it too.
      return scanning ?? begin();
    };
    queued ??= scanning.then(next, next);
    return queued;
  }

  return {
    refresh,
    /** The folder as a scan of the last moments saw it: several reads of one page share it. */
    current: (): Promise<Snapshot> => (last !== null && performance.now() - scannedAt < SHARED_MS ? Promise.resolve(last) : refresh()),
    run: (id: string) =>
      inFolder<Read<RunDetail>>(missing, async (folder) => {
        const read = await readJson(join(folder, "runs", `${checked(id)}.json`));
        if (read.status !== "ok") return read;
        const run = parseRun(id, read.value.raw, deps.now());
        return run === null ? { status: "damaged", message: "Это не запись проверки." } : { status: "ok", value: run };
      }),
    fix: (id: string) =>
      inFolder<Read<FixDetail>>(missing, async (folder) => {
        const read = await readFix(folder, checked(id));
        return read.status === "ok" ? { status: "ok", value: read.value.fix } : read;
      }),
    async diff(id: string): Promise<{ files: { path: string; patch: string }[]; truncated: boolean }> {
      const read = await inFolder<Awaited<ReturnType<typeof readFix>>>(missing, (folder) => readFix(folder, checked(id)));
      if (read.status !== "ok") return { files: [], truncated: false };
      const whole = read.value.diff;
      const lineEnd = whole.lastIndexOf("\n", LIMITS.diff);
      const files = splitDiff(whole.length > LIMITS.diff ? whole.slice(0, lineEnd > 0 ? lineEnd : LIMITS.diff) : whole);
      return { files: files.slice(0, LIMITS.diffFiles), truncated: whole.length > LIMITS.diff || files.length > LIMITS.diffFiles };
    },
    /** The tail of a step's log. The record names the file; it must lie in the logs folder itself. */
    async log(fixId: string, stepId: string): Promise<{ found: boolean; text: string; skippedBytes: number }> {
      const none = { found: false, text: "", skippedBytes: 0 };
      const folder = await deps.folder();
      if (folder === null) return none;
      const read = await readFix(folder, checked(fixId));
      const name = read.status === "ok" ? read.value.fix.steps.find((step) => step.id === stepId)?.log : null;
      if (!name || !ID_PATTERN.test(name)) return none;
      try {
        const logs = join(folder, "logs");
        // A `logs` that is itself a link would lead out of the state folder.
        if ((await realpath(logs)) !== join(await realpath(folder), "logs")) return none;
        const { handle, size } = await openPlain(join(logs, name));
        try {
          const start = Math.max(0, size - LIMITS.log);
          const buffer = await readRange(handle, start, size - start);
          let from = 0;
          // Do not begin inside a UTF-8 character.
          while (start > 0 && from < 3 && from < buffer.length && (buffer[from]! & 0xc0) === 0x80) from++;
          return { found: true, text: plain(buffer.subarray(from).toString("utf8")), skippedBytes: start + from };
        } finally {
          await handle.close();
        }
      } catch {
        return none;
      }
    },
  };
}

/** Terminal colours and other control characters have no place in the page. */
function plain(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

/** A fix belongs to the audit it names and to any that lists it. */
export const belongs = (fix: { id: string; runId: string | null }, run: { id: string; fixIds: readonly string[] }) => run.id === fix.runId || run.fixIds.includes(fix.id);
