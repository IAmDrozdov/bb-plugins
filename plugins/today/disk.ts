// «Диск» on the server: runs the host scan and cleanup one at a time, keeps the history and the cleanup log.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { cleanResultSchema, scanSchema, type Action, type CleanResult, type DiskItem, type DiskScan, type Layout } from "./disk-model";

type Database = ReturnType<BbPluginApi["storage"]["database"]>;

/** A cleanup acts only on a scan this fresh; the host checks every item again anyway. */
export const MAX_SCAN_AGE_MS = 60 * 60_000;
const HISTORY_SCANS = 60;

const archiveSchema = z.object({ at: z.number(), copied: z.number(), updated: z.number(), versions: z.number(), failed: z.number() });
export const diskViewSchema = z.object({
  scan: scanSchema.nullable(),
  busy: z.object({ kind: z.enum(["scan", "clean"]), startedAt: z.number(), count: z.number() }).nullable(),
  error: z.string().nullable(),
  lastClean: z.object({ at: z.number(), results: z.array(cleanResultSchema) }).nullable(),
  archive: archiveSchema.nullable(),
  /** The archive folder as the setting has it; empty when there is no archive. */
  archiveFolder: z.string(),
  /** Bytes used on the disk at each stored scan, oldest first. */
  history: z.array(z.object({ at: z.number(), used: z.number() })),
});
export type DiskView = z.infer<typeof diskViewSchema>;

export interface DiskDeps {
  db: Database;
  kv: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
  host: {
    scan(input: { roots: string[]; inUse: string[]; layout: Layout }): Promise<DiskScan>;
    clean(input: {
      roots: string[];
      inUse: string[];
      layout: Layout;
      items: { id: string; title: string; bytes: number; fingerprint: string; group: "safe" | "ask"; action: Action }[];
    }): Promise<{ results: CleanResult[] }>;
    archive(
      input: Pick<Layout, "archive"> & { second: string | null },
    ): Promise<{ copied: number; updated: number; versions: number; failed: string[] }>;
  };
  /** Folders searched for repositories, absolute. */
  roots(): Promise<string[]>;
  /** Folders bb environments use now. */
  inUse(): Promise<string[]>;
  /** Throws when a setting is not usable: a scan or a cleanup must not guess. */
  layout(): Promise<Layout>;
  /** The second Claude Code account's config folder as typed, whose transcripts are archived too; null without one. */
  secondClaude(): Promise<string | null>;
  now(): number;
  changed(): void;
  warn(message: string): void;
}

export interface Disk {
  view(): Promise<DiskView>;
  /** Starts archive + scan unless something runs; false when it did not start. */
  refresh(): boolean;
  /** Starts a cleanup of these items of the scan taken at `scannedAt`; throws with a Russian message when it cannot start. */
  clean(ids: string[], scannedAt: number): void;
  /** Resolves when the running work ends; for tests. */
  settled(): Promise<void>;
}

function target(action: Action): string {
  switch (action.kind) {
    case "worktree":
    case "worktree-submodules":
      return action.path;
    case "worktree-prune":
      return action.repo;
    case "containers":
      return [...action.names, ...action.volumes].join(", ");
    case "volume":
      return action.name;
    case "image":
      return action.id;
    case "cache":
      return action.id;
    default:
      return action.kind;
  }
}

export function createDisk(deps: DiskDeps): Disk {
  const { db } = deps;
  let scan: DiskScan | null = null;
  let loaded = false;
  let busy: DiskView["busy"] = null;
  let running: Promise<void> = Promise.resolve();
  let error: string | null = null;
  let lastClean: DiskView["lastClean"] = null;
  let archive: DiskView["archive"] = null;

  const addScanRow = db.prepare("INSERT OR REPLACE INTO disk_scans (scanned_at, area, bytes) VALUES (?, ?, ?)");
  const addLog = db.prepare(
    `INSERT INTO disk_cleanup_log (at, item_id, kind, title, target, detail, bytes, outcome, message)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateLog = db.prepare("UPDATE disk_cleanup_log SET outcome = ?, message = ? WHERE id = ?");

  async function load() {
    if (loaded) return;
    loaded = true;
    const parse = <T>(schema: z.ZodType<T>, value: unknown) => {
      const parsed = schema.safeParse(value);
      return parsed.success ? parsed.data : null;
    };
    scan ??= parse(scanSchema, await deps.kv.get("disk.scan"));
    lastClean ??= parse(diskViewSchema.shape.lastClean, await deps.kv.get("disk.lastClean"));
    archive ??= parse(diskViewSchema.shape.archive, await deps.kv.get("disk.archive"));
  }

  async function keep(key: string, value: unknown) {
    try {
      await deps.kv.set(key, value);
    } catch (cause) {
      // Too large for kv or kv unavailable: the value lives until the plugin reloads.
      deps.warn(`could not store ${key}: ${String(cause)}`);
    }
  }

  /** A failed copy is logged and never holds the scan up. */
  async function runArchive(folder: string) {
    try {
      const second = await deps.secondClaude().catch((cause: unknown) => {
        deps.warn(`archive: second account skipped: ${String(cause)}`);
        return null;
      });
      const copied = await deps.host.archive({ archive: folder, second });
      archive = { at: deps.now(), copied: copied.copied, updated: copied.updated, versions: copied.versions, failed: copied.failed.length };
      for (const failure of copied.failed.slice(0, 20)) deps.warn(`archive: ${failure}`);
      await keep("disk.archive", archive);
    } catch (cause) {
      deps.warn(`archive failed: ${String(cause)}`);
    }
  }

  async function runScan() {
    busy = { kind: "scan", startedAt: deps.now(), count: 0 };
    deps.changed();
    try {
      const [roots, inUse, layout] = await Promise.all([deps.roots(), deps.inUse(), deps.layout()]);
      if (layout.archive !== "") await runArchive(layout.archive);
      const fresh = await deps.host.scan({ roots, inUse, layout });
      scan = fresh;
      error = null;
      db.transaction(() => {
        for (const area of fresh.areas) addScanRow.run(fresh.scannedAt, area.id, Math.round(area.safe + area.ask + area.keep + area.protected));
        if (fresh.disk) {
          addScanRow.run(fresh.scannedAt, "_used", Math.round(fresh.disk.used));
          addScanRow.run(fresh.scannedAt, "_free", Math.round(fresh.disk.free));
        }
      })();
      await keep("disk.scan", fresh);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      busy = null;
      deps.changed();
    }
  }

  function start(work: () => Promise<void>) {
    running = work().catch((cause: unknown) => deps.warn(`disk: ${String(cause)}`));
  }

  async function runClean(items: DiskItem[], refused: CleanResult[]) {
    busy = { kind: "clean", startedAt: deps.now(), count: items.length };
    deps.changed();
    const at = deps.now();
    let results: CleanResult[] = [];
    const failed = (message: string) => (entry: DiskItem): CleanResult => ({ id: entry.id, title: entry.title, outcome: "failed", message, bytes: 0 });
    try {
      const byId = new Map(scan?.items.map((entry) => [entry.id, entry]));
      const log = (id: string, title: string, outcome: string, message: string) => {
        const entry = byId.get(id);
        return addLog.run(
          at,
          id,
          entry?.action?.kind ?? "none",
          title,
          entry?.action ? target(entry.action) : "",
          JSON.stringify({ group: entry?.group ?? null, fingerprint: entry?.fingerprint ?? null, reasons: entry?.reasons ?? [], action: entry?.action ?? null }),
          Math.round(entry?.bytes ?? 0),
          outcome,
          message,
        ).lastInsertRowid;
      };
      // Written before the host acts: if the plugin stops halfway, the log still shows what was attempted.
      const rows = new Map<string, number | bigint>();
      let send = items;
      try {
        db.transaction(() => {
          for (const result of refused) log(result.id, result.title, result.outcome, result.message);
          for (const entry of items) rows.set(entry.id, log(entry.id, entry.title, "pending", "Отправлено на машину, ответа ещё нет"));
        })();
      } catch (cause) {
        // No deletion without its log row.
        results = items.map(failed(`Журнал очистки не записался, ничего не удалено (${String(cause)})`));
        send = [];
      }
      if (send.length > 0) {
        try {
          const [roots, inUse, layout] = await Promise.all([deps.roots(), deps.inUse(), deps.layout()]);
          results = (
            await deps.host.clean({
              roots,
              inUse,
              layout,
              items: send.map((entry) => ({
                id: entry.id,
                title: entry.title,
                bytes: entry.bytes,
                fingerprint: entry.fingerprint,
                group: entry.group === "safe" ? ("safe" as const) : ("ask" as const),
                action: entry.action!,
              })),
            })
          ).results;
        } catch (cause) {
          // Nothing says how far the host got: every item is reported unknown and the scan shows what is left.
          results = send.map(failed(`Машина не ответила, результат неизвестен (${cause instanceof Error ? cause.message : String(cause)})`));
        }
        const answered = new Set(results.map((result) => result.id));
        for (const entry of send) if (!answered.has(entry.id)) results.push(failed("Машина не вернула результат, он неизвестен")(entry));
        try {
          db.transaction(() => {
            for (const result of results) {
              const row = rows.get(result.id);
              if (row === undefined) log(result.id, result.title, result.outcome, result.message);
              else updateLog.run(result.outcome, result.message, row);
            }
          })();
        } catch (cause) {
          deps.warn(`disk clean log: ${String(cause)}`);
          results = results.map((result) => ({ ...result, message: `${String(result.message)} (в журнал не записалось)` }));
        }
      }
    } catch (cause) {
      deps.warn(`disk clean: ${String(cause)}`);
    } finally {
      lastClean = { at, results: [...refused, ...results] };
      await keep("disk.lastClean", lastClean);
      busy = null;
      deps.changed();
    }
    // What is left, as the disk sees it now.
    await runScan();
  }

  return {
    async view() {
      await load();
      const history = (
        db
          .prepare("SELECT scanned_at AS at, bytes AS used FROM disk_scans WHERE area = '_used' ORDER BY scanned_at DESC LIMIT ?")
          .all(HISTORY_SCANS) as { at: number; used: number }[]
      ).reverse();
      const folder = await deps.layout().then((layout) => layout.archive, () => "");
      return { scan, busy, error, lastClean, archive: folder === "" ? null : archive, archiveFolder: folder, history };
    },
    refresh() {
      if (busy !== null) return false;
      busy = { kind: "scan", startedAt: deps.now(), count: 0 };
      start(async () => {
        try {
          await load();
        } catch (cause) {
          deps.warn(`disk: could not read the stored scan: ${String(cause)}`);
        }
        await runScan();
      });
      return true;
    },
    clean(ids, scannedAt) {
      if (busy !== null) throw new Error(busy.kind === "scan" ? "Идёт скан: дождитесь его конца." : "Уже идёт очистка.");
      if (scan === null) throw new Error("Сначала нажмите «Обновить»: скана ещё нет.");
      if (scan.scannedAt !== scannedAt) throw new Error("Скан обновился, пока вы выбирали: проверьте список ещё раз.");
      if (deps.now() - scan.scannedAt > MAX_SCAN_AGE_MS) throw new Error("Скан старше часа: обновите его перед очисткой.");
      const wanted = [...new Set(ids)];
      if (wanted.length === 0) throw new Error("Ничего не выбрано.");
      const items: DiskItem[] = [];
      const refused: CleanResult[] = [];
      for (const id of wanted) {
        const entry = scan.items.find((candidate) => candidate.id === id);
        if (entry === undefined) refused.push({ id, title: id, outcome: "refused", message: "Этого нет в последнем скане", bytes: 0 });
        else if (entry.action === null || (entry.group !== "safe" && entry.group !== "ask"))
          refused.push({ id, title: entry.title, outcome: "refused", message: `Это нельзя удалять: ${entry.reasons[0] ?? entry.group}`, bytes: 0 });
        else items.push(entry);
      }
      busy = { kind: "clean", startedAt: deps.now(), count: items.length };
      start(() => runClean(items, refused));
    },
    settled: () => running,
  };
}
