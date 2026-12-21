// The server side of «Диск»: one job at a time, refusals before the host, the cleanup log and history.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createDisk, MAX_SCAN_AGE_MS, type DiskDeps } from "./disk";
import type { CleanResult, DiskItem, DiskScan } from "./disk-model";
import { createTodos, MIGRATIONS } from "./todos";

const hosts: { dispose(): Promise<void> }[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
});

const T0 = new Date(2026, 11, 16, 12, 0).getTime();
const HEAD = "a".repeat(40);

function entry(id: string, group: DiskItem["group"], bytes = 1000): DiskItem {
  const worktree = id.startsWith("wt:");
  return {
    id,
    category: worktree ? "worktree" : "cache",
    area: worktree ? "wt:other" : "cache",
    title: id,
    detail: "",
    bytes,
    group,
    reasons: [`причина ${group}`],
    fingerprint: worktree ? `${HEAD}|feature` : id,
    action: group === "protected" || group === "keep" ? null : worktree ? { kind: "worktree", repo: "/Users/u/work/p", path: `/Users/u/work/${id.slice(3)}`, head: HEAD } : { kind: "cache", id: "uv" },
  };
}
const ITEMS = [entry("wt:a", "safe", 2000), entry("cache:uv", "ask", 5000), entry("wt:b", "keep"), entry("protected:claude", "protected")];

function scanAt(at: number, used = 500, items = ITEMS): DiskScan {
  return {
    scannedAt: at,
    disk: { total: 1000, used, free: 1000 - used },
    items,
    areas: [{ id: "wt:other", title: "Ворктри", category: "worktree", safe: 2000, ask: 0, keep: 1000, protected: 0 }],
    warnings: [],
  };
}

async function setup() {
  const { bb, harness } = createFakePluginHost({ pluginId: "today" });
  hosts.push(harness.lifecycle);
  await createTodos(bb.storage, { today: () => "2026-12-16", changed: () => {}, warn: () => {} });
  const db = bb.storage.database();
  const state = {
    now: T0,
    calls: [] as string[],
    sent: [] as string[][],
    groups: [] as string[][],
    /** Log rows the host could already see when it was called. */
    logged: [] as { item_id: string; outcome: string }[],
    used: 500,
    scanFails: false,
    archiveFails: false,
    archive: "~/transcripts",
    /** The second Claude Code account's folder, or the error its setting gives. */
    second: null as string | Error | null,
    archivedSecond: [] as (string | null)[],
    cleanFails: false,
    kvFails: false,
    /** Lets a test hold the host scan open, to see the card busy. */
    gate: null as Promise<void> | null,
    results: (ids: string[]): CleanResult[] => ids.map((id) => ({ id, title: id, outcome: "removed", message: "Удалено", bytes: 1000 })),
    warnings: [] as string[],
    changes: 0,
  };
  const deps: DiskDeps = {
    db,
    kv: {
      get: (key) => bb.storage.kv.get(key),
      set: async (key, value) => {
        if (state.kvFails) throw new Error("value too large");
        await bb.storage.kv.set(key, value);
      },
    },
    host: {
      scan: async () => {
        state.calls.push("scan");
        if (state.gate) await state.gate;
        if (state.scanFails) throw new Error("Машина недоступна");
        return scanAt(state.now, state.used);
      },
      clean: async ({ items }) => {
        state.calls.push("clean");
        state.sent.push(items.map((item) => item.id));
        state.groups.push(items.map((item) => item.group));
        state.logged = db.prepare("SELECT item_id, outcome FROM disk_cleanup_log ORDER BY id").all() as { item_id: string; outcome: string }[];
        if (state.cleanFails) throw new Error("timeout");
        return { results: state.results(items.map((item) => item.id)) };
      },
      archive: async ({ second }) => {
        state.calls.push("archive");
        state.archivedSecond.push(second);
        if (state.archiveFails) throw new Error("disk full");
        return { copied: 3, updated: 1, versions: 0, failed: [] };
      },
    },
    roots: async () => ["/Users/u/work"],
    layout: async () => ({ runsFolder: "agent_runs", standPrefixes: ["task", "job"], archive: state.archive }),
    inUse: async () => [],
    secondClaude: async () => {
      if (state.second instanceof Error) throw state.second;
      return state.second;
    },
    now: () => state.now,
    changed: () => void (state.changes += 1),
    warn: (message) => void state.warnings.push(message),
  };
  const disk = createDisk(deps);
  const log = () =>
    db.prepare("SELECT item_id, kind, target, outcome, message, bytes FROM disk_cleanup_log ORDER BY id").all() as {
      item_id: string;
      kind: string;
      target: string;
      outcome: string;
      message: string;
      bytes: number;
    }[];
  return { disk, deps, state, log, bb, db };
}

async function scanned() {
  const context = await setup();
  expect(context.disk.refresh()).toBe(true);
  await context.disk.settled();
  context.state.calls.length = 0;
  return context;
}

it("archives the transcripts before every scan and keeps the size history", async () => {
  const { disk, state } = await setup();
  expect((await disk.view()).scan).toBeNull();

  expect(disk.refresh()).toBe(true);
  expect(disk.refresh()).toBe(false);
  expect((await disk.view()).busy).toMatchObject({ kind: "scan" });
  await disk.settled();
  expect(state.calls).toEqual(["archive", "scan"]);

  state.now += 60_000;
  state.used = 450;
  disk.refresh();
  await disk.settled();
  const view = await disk.view();
  expect(view.busy).toBeNull();
  expect(view.archive).toMatchObject({ copied: 3, updated: 1, failed: 0 });
  expect(view.history).toEqual([
    { at: T0, used: 500 },
    { at: T0 + 60_000, used: 450 },
  ]);
});

it("skips the archive while no folder is set", async () => {
  const { disk, state } = await setup();
  state.archive = "";
  disk.refresh();
  await disk.settled();
  expect(state.calls).toEqual(["scan"]);
  expect(await disk.view()).toMatchObject({ archive: null, archiveFolder: "" });
});

it("scans even when the archive fails, and says so in the log", async () => {
  const { disk, state } = await setup();
  state.archiveFails = true;
  disk.refresh();
  await disk.settled();
  expect((await disk.view()).scan).not.toBeNull();
  expect(state.warnings.join(" ")).toContain("archive failed");
});

it("archives a second Claude Code account's transcripts too, and the first account's when its setting is malformed", async () => {
  const { disk, state } = await setup();
  state.second = "~/.claude-second";
  disk.refresh();
  await disk.settled();
  state.second = new Error("Папка второго аккаунта Claude Code в настройках — полный путь или путь от «~/».");
  disk.refresh();
  await disk.settled();
  expect(state.archivedSecond).toEqual(["~/.claude-second", null]);
  expect(state.warnings).toEqual([
    "archive: second account skipped: Error: Папка второго аккаунта Claude Code в настройках — полный путь или путь от «~/».",
  ]);
  expect((await disk.view()).archive).toMatchObject({ copied: 3 });
});

it("keeps the last good scan and shows the error when a scan fails", async () => {
  const { disk, state } = await scanned();
  state.scanFails = true;
  state.now += 60_000;
  disk.refresh();
  await disk.settled();
  const view = await disk.view();
  expect(view.error).toBe("Машина недоступна");
  expect(view.scan?.scannedAt).toBe(T0);
  expect(view.busy).toBeNull();
});

it("refuses to start a cleanup without a fresh scan, while busy, or with nothing chosen", async () => {
  const empty = await setup();
  expect(() => empty.disk.clean(["wt:a"], T0)).toThrow(/скана ещё нет/);

  const { disk, state } = await scanned();
  expect(() => disk.clean([], T0)).toThrow(/Ничего не выбрано/);

  let open!: () => void;
  state.gate = new Promise((resolve) => (open = resolve));
  disk.refresh();
  expect(() => disk.clean(["wt:a"], T0)).toThrow(/Идёт скан/);
  open();
  await disk.settled();
  state.gate = null;

  state.now += MAX_SCAN_AGE_MS + 1;
  expect(() => disk.clean(["wt:a"], T0)).toThrow(/старше часа/);
  expect(state.calls).not.toContain("clean");
});

it("refuses a cleanup chosen from an older scan than the one it has now", async () => {
  const { disk, state } = await scanned();
  state.now += 60_000;
  disk.refresh();
  await disk.settled();
  expect(() => disk.clean(["wt:a"], T0)).toThrow(/Скан обновился/);
  expect(state.calls).not.toContain("clean");
});

it("writes each item to the log before the host acts, and tells the host the group the owner saw", async () => {
  const { disk, state, log } = await scanned();
  disk.clean(["wt:a", "cache:uv"], T0);
  await disk.settled();
  expect(state.logged).toEqual([
    { item_id: "wt:a", outcome: "pending" },
    { item_id: "cache:uv", outcome: "pending" },
  ]);
  expect(state.groups).toEqual([["safe", "ask"]]);
  expect(log().map((row) => row.outcome)).toEqual(["removed", "removed"]);
});

it("reports an item the host did not answer for as unknown", async () => {
  const { disk, state, log } = await scanned();
  state.results = () => [{ id: "wt:a", title: "wt:a", outcome: "removed", message: "Удалено", bytes: 2000 }];
  disk.clean(["wt:a", "cache:uv"], T0);
  await disk.settled();
  expect(log().map((row) => [row.item_id, row.outcome])).toEqual([
    ["wt:a", "removed"],
    ["cache:uv", "failed"],
  ]);
});

it("shows the result even when the log could not take it, is not stuck busy, and scans again", async () => {
  const { disk, state } = await scanned();
  state.results = (ids) => ids.map((id) => ({ id, title: id, outcome: "removed", message: {} as unknown as string, bytes: 0 }));
  disk.clean(["wt:a"], T0);
  await disk.settled();
  const view = await disk.view();
  expect(view.busy).toBeNull();
  expect(view.lastClean?.results[0]).toMatchObject({ id: "wt:a", outcome: "removed" });
  expect(view.lastClean?.results[0]?.message).toContain("в журнал не записалось");
  expect(state.calls).toEqual(["clean", "archive", "scan"]);
  expect(state.warnings.join(" ")).toContain("disk clean log");
});

it("deletes nothing when the log cannot be written", async () => {
  const { disk, state, db } = await scanned();
  db.exec("DROP TABLE disk_cleanup_log");
  disk.clean(["wt:a"], T0);
  await disk.settled();
  expect(state.calls).not.toContain("clean");
  const view = await disk.view();
  expect(view.busy).toBeNull();
  expect(view.lastClean?.results[0]).toMatchObject({ outcome: "failed" });
  expect(view.lastClean?.results[0]?.message).toMatch(/ничего не удалено/);
});

it("scans even when the stored scan cannot be read", async () => {
  const { disk, deps, state } = await setup();
  deps.kv.get = async () => {
    throw new Error("kv offline");
  };
  disk.refresh();
  await disk.settled();
  expect((await disk.view()).scan?.scannedAt).toBe(T0);
  expect(state.warnings.join(" ")).toContain("kv offline");
});

it("refuses a second cleanup while one runs", async () => {
  const { disk, state } = await scanned();
  let open!: () => void;
  state.gate = new Promise((resolve) => (open = resolve));
  disk.clean(["wt:a"], T0);
  expect(() => disk.clean(["wt:a"], T0)).toThrow(/Уже идёт очистка/);
  open();
  await disk.settled();
});

it("never sends the host what is kept, protected or not in the scan", async () => {
  const { disk, state, log } = await scanned();
  disk.clean(["wt:a", "cache:uv", "wt:b", "protected:claude", "wt:forged", "wt:a"], T0);
  await disk.settled();

  expect(state.sent).toEqual([["wt:a", "cache:uv"]]);
  const view = await disk.view();
  expect(view.lastClean?.results.map((result) => [result.id, result.outcome])).toEqual([
    ["wt:b", "refused"],
    ["protected:claude", "refused"],
    ["wt:forged", "refused"],
    ["wt:a", "removed"],
    ["cache:uv", "removed"],
  ]);
  expect(view.lastClean?.results[0]?.message).toBe("Это нельзя удалять: причина keep");
  expect(log().map((row) => [row.item_id, row.kind, row.target, row.outcome])).toEqual([
    ["wt:b", "none", "", "refused"],
    ["protected:claude", "none", "", "refused"],
    ["wt:forged", "none", "", "refused"],
    ["wt:a", "worktree", "/Users/u/work/a", "removed"],
    ["cache:uv", "cache", "uv", "removed"],
  ]);
});

it("does not call the host at all when every chosen item is refused", async () => {
  const { disk, state, log } = await scanned();
  disk.clean(["protected:claude"], T0);
  await disk.settled();
  expect(state.calls).not.toContain("clean");
  expect(log()).toHaveLength(1);
});

it("marks every item unknown when the host does not answer, and scans again", async () => {
  const { disk, state, log } = await scanned();
  state.cleanFails = true;
  disk.clean(["wt:a", "cache:uv"], T0);
  await disk.settled();
  expect(log().map((row) => row.outcome)).toEqual(["failed", "failed"]);
  expect(log()[0]?.message).toMatch(/результат неизвестен/);
  expect(state.calls).toEqual(["clean", "archive", "scan"]);
});

it("logs what the host refused with its reason", async () => {
  const { disk, state, log } = await scanned();
  state.results = (ids) => ids.map((id) => ({ id, title: id, outcome: "refused", message: "Появились незакоммиченные изменения", bytes: 0 }));
  disk.clean(["wt:a"], T0);
  await disk.settled();
  expect(log()).toEqual([{ item_id: "wt:a", kind: "worktree", target: "/Users/u/work/a", outcome: "refused", message: "Появились незакоммиченные изменения", bytes: 2000 }]);
});

it("keeps the scan in memory when storing it fails", async () => {
  const { disk, state } = await setup();
  state.kvFails = true;
  disk.refresh();
  await disk.settled();
  expect((await disk.view()).scan?.scannedAt).toBe(T0);
  expect(state.warnings.join(" ")).toContain("could not store disk.scan");
});

it("reads the last scan and cleanup back after a reload", async () => {
  const { disk, deps } = await scanned();
  disk.clean(["wt:a"], T0);
  await disk.settled();
  const reloaded = createDisk(deps);
  const view = await reloaded.view();
  expect(view.scan?.scannedAt).toBe(T0);
  expect(view.lastClean?.results.map((result) => result.id)).toEqual(["wt:a"]);
  expect(view.archive).toMatchObject({ copied: 3 });
});

it("adds its tables without touching the todos, after a copy of the old database", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "today" });
  hosts.push(harness.lifecycle);
  const host = { today: () => "2026-12-16", changed: () => {}, warn: () => {} };
  const before = await createTodos(bb.storage, host, MIGRATIONS.slice(0, -2));
  await before.add("купить хлеб", "2026-12-16");

  const after = await createTodos(bb.storage, host);
  expect(after.list("2026-12-16").map((todo) => todo.title)).toEqual(["купить хлеб"]);
  const tables = (bb.storage.database().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'disk_%' ORDER BY name").all() as { name: string }[]).map(
    (row) => row.name,
  );
  expect(tables).toEqual(["disk_cleanup_log", "disk_scans"]);
  expect(readdirSync(join(bb.storage.experimental_directory(), "copies"))).toContain(`schema-${MIGRATIONS.length - 2}.db`);
});
