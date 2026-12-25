import { afterEach, expect, it } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import type { LogFile } from "./host-contract";
import { createTodos } from "./todos";
import { createUsage, projectOfLog, shortName, type ReadResult, type SecondAccount, type ThreadInfo, type UsageDeps } from "./usage";
import { emptyHour, type HourUsage, type LimitReading, type Provider } from "./usage-parse";

type Hours = (Partial<HourUsage> & { hour: number })[];

const hosts: { dispose(): Promise<void> }[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
});

const NOW = new Date(2026, 11, 15, 15, 0).getTime();
const hourOf = (date: Date) => Math.floor(date.getTime() / 3_600_000);
const TODAY_10 = hourOf(new Date(2026, 11, 15, 10));
const YESTERDAY_10 = hourOf(new Date(2026, 11, 14, 10));
const sid = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;

interface FakeFile extends LogFile {
  hours: Hours;
  limit?: LimitReading;
  aiTitle?: string;
  reset?: boolean;
}

const PROJECTS = [
  { id: "proj_web", name: "acme-web", paths: ["/Users/me/acme-web"] },
  { id: "proj_api", name: "acme-api", paths: ["/Users/me/acme.api"] },
];

async function setup(files: FakeFile[], threads: ThreadInfo[] = [], identities: Record<string, string[]> = {}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "today" });
  hosts.push(harness.lifecycle);
  await createTodos(bb.storage, { today: () => "2026-12-15", changed: () => {}, warn: () => {} });
  const reads: { path: string; offset: number }[][] = [];
  const listings: { since: number; second: { dir: string; since: number } | null }[] = [];
  const state = {
    files,
    limits: { "claude-code": { usedPercent: 30, resetsAt: NOW + 2 * 86_400_000 }, codex: null, "claude-second": null } as Record<
      Provider,
      { usedPercent: number; resetsAt: number } | null
    >,
    limitsAsked: [] as Provider[],
    second: null as SecondAccount | Error | null,
    /** The folder the host was last allowed to read the second account's logs from. */
    secondRead: undefined as string | null | undefined,
    warnings: [] as string[],
    /** The host's listing fails, as when the machine is offline. */
    offline: false,
    /** Paths the host cannot read. */
    unreadable: new Set<string>(),
  };
  const deps: UsageDeps = {
    db: bb.storage.database(),
    kv: bb.storage.kv,
    host: {
      files: async (since, second) => {
        if (state.offline) throw new Error("host offline");
        listings.push({ since, second });
        return state.files
          .filter((file) => file.provider !== "claude-second" || second !== null)
          .map(({ path, provider, sessionId, size, mtimeMs }) => ({ path, provider, sessionId, size, mtimeMs }));
      },
      read: async (batch, second) => {
        state.secondRead = second;
        reads.push(batch.map(({ path, offset }) => ({ path, offset })));
        const failed = batch.filter((entry) => state.unreadable.has(entry.path)).map(({ path }) => ({ path, error: "ENOENT" }));
        const files = batch.filter((entry) => !state.unreadable.has(entry.path)).map((entry): ReadResult => {
          const file = state.files.find((candidate) => candidate.path === entry.path) as FakeFile;
          return {
            path: file.path,
            reset: file.reset ?? false,
            offset: file.size,
            size: file.size,
            mtimeMs: file.mtimeMs,
            carry: "{}",
            hours: file.hours.map((hour) => ({ ...emptyHour(hour.hour), ...hour })),
            limit: file.limit ?? null,
            aiTitle: file.aiTitle ?? null,
            customTitle: null,
          };
        });
        return { files, failed };
      },
      names: async () => ({
        claude: [{ sessionId: sid(3), appSessionId: "local_c", title: "Десктопная сессия" }],
        codex: [],
      }),
    },
    threads: async () => threads,
    projects: async () => PROJECTS,
    identities: async (threadId) => identities[threadId] ?? [],
    limit: async (provider) => {
      state.limitsAsked.push(provider);
      return state.limits[provider];
    },
    second: async () => {
      if (state.second instanceof Error) throw state.second;
      return state.second;
    },
    now: () => NOW,
    changed: () => {},
    warn: (message) => void state.warnings.push(message),
  };
  const usage = createUsage(deps);
  const refresh = async () => {
    expect(usage.refresh()).toBe(true);
    await usage.settled();
  };
  return { usage, reads, listings, state, refresh, kv: bb.storage.kv };
}

const file = (n: number, hours: Hours, extra: Partial<FakeFile> = {}): FakeFile => ({
  path: `/logs/${n}.jsonl`,
  provider: "claude-code",
  sessionId: sid(n),
  size: 100,
  mtimeMs: 1,
  hours,
  ...extra,
});
const thread = (id: string, extra: Partial<ThreadInfo> = {}): ThreadInfo => ({
  id,
  projectId: "proj_web",
  title: id,
  parentThreadId: null,
  visibility: "visible",
  originKind: null,
  originPluginId: null,
  providerId: "claude-code",
  updatedAt: NOW,
  ...extra,
});

it("groups sessions by bb thread, folds hidden workers into their parent and names the rest", async () => {
  const { usage, refresh } = await setup(
    [
      file(1, [{ hour: TODAY_10, tokens: 1000, weighted: 300 }]),
      file(2, [{ hour: TODAY_10, tokens: 500, weighted: 100 }]),
      file(3, [{ hour: TODAY_10, tokens: 200, weighted: 50 }], { aiTitle: "Заголовок из лога" }),
      file(4, [{ hour: TODAY_10, tokens: 999, weighted: 999 }], { provider: "codex" }),
    ],
    [thread("thr_a", { title: "Dashboard" }), thread("thr_w", { visibility: "hidden", parentThreadId: "thr_a" })],
    { thr_a: [sid(1)], thr_w: [sid(2)] },
  );
  await refresh();
  const view = await usage.view("claude-code", null);

  expect(view.to).toBe("2026-12-15");
  expect(view.days).toHaveLength(14);
  const today = view.days[view.days.length - 1];
  expect(today?.sessions.map(({ id, tokens }) => [id, tokens])).toEqual([
    ["thread:thr_a", 1500],
    [`session:${sid(3)}`, 200],
  ]);
  expect(view.entities).toEqual([
    expect.objectContaining({ id: "thread:thr_a", name: "Dashboard", app: "bb", threadId: "thr_a" }),
    // The desktop app's title and id win over the log's AI title, so the link opens the app's session.
    expect.objectContaining({ name: "Десктопная сессия", app: "Claude Code", threadId: null, sessionId: "local_c" }),
  ]);
  // All of the week's usage happened today, so today holds the whole 30%.
  expect(today?.pct).toBeCloseTo(30);
});

it("reads again only the files that changed, from where it stopped", async () => {
  const one = file(1, [{ hour: YESTERDAY_10, tokens: 100, weighted: 10 }]);
  const two = file(2, [{ hour: YESTERDAY_10, tokens: 50, weighted: 5 }]);
  const { usage, reads, refresh } = await setup([one, two]);
  await refresh();
  one.size = 160;
  one.mtimeMs = 2;
  one.hours = [{ hour: TODAY_10, tokens: 60, weighted: 6 }];
  await refresh();

  expect(reads[1]).toEqual([{ path: one.path, offset: 100 }]);
  const view = await usage.view("claude-code", null);
  expect(view.days.slice(-2).map((day) => day.tokens)).toEqual([150, 60]);
});

it("drops what a file counted before when it was rewritten shorter", async () => {
  const one = file(1, [{ hour: YESTERDAY_10, tokens: 100, weighted: 10 }]);
  const { usage, refresh } = await setup([one]);
  await refresh();
  Object.assign(one, { size: 40, mtimeMs: 3, reset: true, hours: [{ hour: TODAY_10, tokens: 40, weighted: 4 }] });
  await refresh();

  const view = await usage.view("claude-code", null);
  expect(view.days.slice(-2).map((day) => day.tokens)).toEqual([0, 40]);
});

it("has no percent without a limit reading, and shows a week further back on request", async () => {
  const { usage, state, refresh } = await setup([file(1, [{ hour: TODAY_10, tokens: 10, weighted: 1 }], { provider: "codex" })]);
  state.limits.codex = null;
  await refresh();

  const view = await usage.view("codex", "2026-12-08");
  expect(view.to).toBe("2026-12-08");
  expect(view.days.every((day) => day.pct === null && day.tokens === 0)).toBe(true);
  expect((await usage.view("codex", null)).days.at(-1)).toMatchObject({ tokens: 10, pct: null });
});

it("keeps the last good data and reports a refresh that failed", async () => {
  const { usage, state, refresh } = await setup([file(1, [{ hour: TODAY_10, tokens: 10, weighted: 1 }])]);
  await refresh();
  state.offline = true;
  await refresh();

  const view = await usage.view("claude-code", null);
  expect(view.error).toBe("host offline");
  expect(view.days.at(-1)?.tokens).toBe(10);
  expect(state.warnings).toEqual(["usage refresh failed: host offline"]);
});

it("rates each Codex week by the limit reading in its own logs, and a fresh week does not spill over", async () => {
  const lastWeekEnd = new Date(2026, 11, 15, 12).getTime();
  const { usage, state, refresh } = await setup([
    file(1, [{ hour: YESTERDAY_10, tokens: 1000, weighted: 200 }], {
      provider: "codex",
      limit: { at: new Date(2026, 11, 14, 11).getTime(), usedPercent: 40, resetsAt: lastWeekEnd },
    }),
    file(2, [{ hour: hourOf(new Date(2026, 11, 15, 13)), tokens: 100, weighted: 5 }], { provider: "codex" }),
    // A week with no reading of its own.
    file(3, [{ hour: hourOf(new Date(2026, 11, 1, 10)), tokens: 500, weighted: 50 }], { provider: "codex" }),
  ]);
  // The provider reports the week that began today: 2% so far, a rate of 0.4% per weighted token.
  state.limits.codex = { usedPercent: 2, resetsAt: lastWeekEnd + 7 * 86_400_000 };
  await refresh();

  const days = (await usage.view("codex", null)).days;
  expect(days.at(-2)?.pct).toBeCloseTo(40);
  expect(days.at(-1)?.pct).toBeCloseTo(2);
  // The readingless week borrows the settled week's 0.2, not the young week's 0.4.
  const older = await usage.view("codex", "2026-12-01");
  expect(older.days.at(-1)?.pct).toBeCloseTo(10);
});

it("shortens a title to its ticket key or its first words", () => {
  expect(shortName("TASK-107 фикс отчёта")).toBe("TASK-107");
  expect(shortName("Фикс для TASK-105 в отчёте")).toBe("TASK-105");
  expect(shortName("[bb] Короткое имя")).toBe("Короткое имя");
  expect(shortName("Обновление панели dashboard")).toBe("Обновление…");
  expect(shortName("Supercalifragilisticexpialidocious")).toBe("Supercalifragi…");
});

it("skips a file the host cannot read and keeps counting the others", async () => {
  const { usage, state, refresh } = await setup([
    file(1, [{ hour: TODAY_10, tokens: 1000, weighted: 300 }]),
    file(2, [{ hour: TODAY_10, tokens: 500, weighted: 100 }]),
  ]);
  state.unreadable.add("/logs/2.jsonl");
  await refresh();
  const view = await usage.view("claude-code", null);
  expect(view.days.at(-1)?.tokens).toBe(1000);
  expect(view.error).toBeNull();
  expect(state.warnings).toEqual(["could not read /logs/2.jsonl: ENOENT"]);
  // The next refresh tries it again.
  state.unreadable.clear();
  await refresh();
  expect((await usage.view("claude-code", null)).days.at(-1)?.tokens).toBe(1500);
});

it("re-reads every log from the start after a parser change without counting twice", async () => {
  const { usage, reads, refresh, kv } = await setup([file(1, [{ hour: TODAY_10, tokens: 1000, weighted: 300 }])]);
  await refresh();
  await kv.set("usage.scanVersion", 0);
  await kv.set("usage.rescanMarked", 0);
  await refresh();
  expect(reads.at(-1)).toEqual([{ path: "/logs/1.jsonl", offset: 0 }]);
  expect((await usage.view("claude-code", null)).days.at(-1)?.tokens).toBe(1000);
  // Nothing is left marked: the next refresh reads nothing.
  await refresh();
  expect(reads).toHaveLength(2);
});

it("resumes a rescan that failed halfway", async () => {
  const { usage, reads, state, refresh, kv } = await setup([
    file(1, [{ hour: TODAY_10, tokens: 1000, weighted: 300 }]),
    file(2, [{ hour: TODAY_10, tokens: 500, weighted: 100 }]),
  ]);
  await refresh();
  await kv.set("usage.scanVersion", 0);
  await kv.set("usage.rescanMarked", 0);
  state.unreadable.add("/logs/2.jsonl");
  await refresh();
  // Until it is read again, the marked file keeps its old counts.
  expect((await usage.view("claude-code", null)).days.at(-1)?.tokens).toBe(1500);
  state.unreadable.clear();
  await refresh();
  expect(reads.at(-1)).toEqual([{ path: "/logs/2.jsonl", offset: 0 }]);
  expect((await usage.view("claude-code", null)).days.at(-1)?.tokens).toBe(1500);
});

it("sums the calendar's days over sessions, and has a split only for days read with it", async () => {
  const { usage, refresh } = await setup(
    [
      file(1, [{ hour: TODAY_10, tokens: 100, weighted: 1, read: 90, written: 10, messages: 2 }]),
      file(2, [{ hour: TODAY_10, tokens: 50, weighted: 1, read: 40, written: 10, messages: 1 }]),
      file(4, [{ hour: YESTERDAY_10, tokens: 30, weighted: 1 }]),
      file(5, [{ hour: hourOf(new Date(2025, 10, 1, 10)), tokens: 7, weighted: 1 }]),
    ],
    [thread("a"), thread("b", { visibility: "hidden", parentThreadId: "a" })],
    { a: [sid(1)], b: [sid(2)] },
  );
  await refresh();
  const heat = await usage.heat("claude-code");
  // More than 53 weeks back is out of the calendar.
  expect(heat.days).toEqual([
    { day: "2026-12-14", tokens: 30, sessions: 1, detail: null },
    { day: "2026-12-15", tokens: 150, sessions: 1, detail: { read: 130, written: 20, messages: 2 } },
  ]);
  // The hidden worker's first prompt was its parent's, not the user's.
  expect((await usage.heat("codex")).days).toEqual([]);
});

it("replaces the split of a rewritten file instead of adding to it", async () => {
  const one = file(1, [{ hour: TODAY_10, tokens: 100, weighted: 1, read: 90, written: 10, messages: 2 }]);
  const { usage, refresh } = await setup([one]);
  await refresh();
  Object.assign(one, { size: 40, mtimeMs: 3, reset: true, hours: [{ hour: TODAY_10, tokens: 40, weighted: 4, read: 30, written: 10, messages: 1 }] });
  await refresh();
  expect((await usage.heat("claude-code")).days[0]?.detail).toEqual({ read: 30, written: 10, messages: 1 });
});

it("counts a Codex log once after Codex moved it to the archive", async () => {
  const log = file(1, [{ hour: TODAY_10, tokens: 10, weighted: 1 }], { provider: "codex", path: "/codex/sessions/rollout-1.jsonl" });
  const { usage, refresh } = await setup([log]);
  await refresh();
  log.path = "/codex/archived_sessions/rollout-1.jsonl";
  await refresh();
  expect((await usage.heat("codex")).days.map((day) => day.tokens)).toEqual([10]);
});

it("leaves out the prompt an agent started a child thread with, but not one the user started by a button or a fork", async () => {
  const child = { parentThreadId: "top" };
  const logs = [1, 2, 3, 4].map((n) =>
    file(n, [
      { hour: YESTERDAY_10, tokens: 10, weighted: 1, written: 10, messages: 1 },
      { hour: TODAY_10, tokens: 10, weighted: 1, written: 10, messages: 2 },
    ]),
  );
  const { usage, refresh } = await setup(
    logs,
    [thread("top"), thread("agent", child), thread("button", { ...child, originPluginId: "new-subthread" }), thread("fork", { ...child, originKind: "fork" })],
    { top: [sid(1)], agent: [sid(2)], button: [sid(3)], fork: [sid(4)] },
  );
  await refresh();
  expect((await usage.heat("claude-code")).days.map((day) => day.detail?.messages)).toEqual([3, 8]);
});

const secondFile = (n: number, hours: Hours) => file(n, hours, { provider: "claude-second", path: `/second/${n}.jsonl` });
const SECOND_ACCOUNT: SecondAccount = { dir: "~/.claude-second", title: "Claude Code 2", providerId: "acp-second" };

it("counts a second Claude Code account on its own tab, with its bb threads and its weekly limit", async () => {
  const { usage, state, refresh } = await setup(
    [
      file(1, [{ hour: TODAY_10, tokens: 1000, weighted: 300 }]),
      secondFile(5, [{ hour: TODAY_10, tokens: 400, weighted: 100 }]),
      secondFile(6, [{ hour: TODAY_10, tokens: 100, weighted: 100 }]),
    ],
    [thread("thr_w", { title: "Тред второго аккаунта", providerId: "acp-second" }), thread("thr_m")],
    { thr_w: [sid(5)], thr_m: [sid(1)] },
  );
  state.second = SECOND_ACCOUNT;
  state.limits["claude-second"] = { usedPercent: 10, resetsAt: NOW + 86_400_000 };
  await refresh();

  const view = await usage.view("claude-second", null);
  expect(view.second).toBe("Claude Code 2");
  expect(view.days.at(-1)?.sessions.map(({ id, tokens }) => [id, tokens])).toEqual([
    ["thread:thr_w", 400],
    [`session:${sid(6)}`, 100],
  ]);
  expect(view.entities).toEqual([
    expect.objectContaining({ id: "thread:thr_w", app: "bb", threadId: "thr_w", providerId: "claude-second" }),
    // No app resumes a session of the second account.
    expect.objectContaining({ id: `session:${sid(6)}`, app: null, threadId: null }),
  ]);
  expect(view.days.at(-1)?.pct).toBeCloseTo(10);
  expect(state.secondRead).toBe("~/.claude-second");
  // The first account counts only its own logs.
  expect((await usage.view("claude-code", null)).days.at(-1)?.tokens).toBe(1000);
});

it("adds every provider up in one view, without a share of a limit", async () => {
  const { usage, state, refresh } = await setup(
    [
      file(1, [{ hour: TODAY_10, tokens: 1000, weighted: 300, written: 1000, messages: 2 }]),
      file(2, [{ hour: TODAY_10, tokens: 300, weighted: 90, written: 300, messages: 1 }], { provider: "codex" }),
      secondFile(5, [{ hour: TODAY_10, tokens: 400, weighted: 100, written: 400, messages: 1 }]),
      file(7, [{ hour: YESTERDAY_10, tokens: 50, weighted: 10, written: 50 }], { provider: "codex" }),
    ],
    [thread("thr_m"), thread("thr_x", { providerId: "codex", visibility: "hidden", parentThreadId: "thr_m" })],
    { thr_m: [sid(1)], thr_x: [sid(2)] },
  );
  state.second = SECOND_ACCOUNT;
  state.limits.codex = { usedPercent: 12, resetsAt: NOW + 86_400_000 };
  await refresh();

  const view = await usage.view("all", null);
  // A Codex worker counts toward the Claude thread that started it.
  expect(view.days.at(-1)).toEqual({
    day: "2026-12-15",
    tokens: 1700,
    pct: null,
    sessions: [
      { id: "thread:thr_m", tokens: 1300, pct: null, count: 1 },
      { id: `session:${sid(5)}`, tokens: 400, pct: null, count: 1 },
    ],
  });
  // Each session outside bb keeps the app of its own provider.
  expect(new Map(view.entities.map(({ id, app, providerId }) => [id, [app, providerId]]))).toEqual(
    new Map([
      ["thread:thr_m", ["bb", "claude-code"]],
      [`session:${sid(5)}`, [null, "claude-second"]],
      [`session:${sid(7)}`, ["Codex", "codex"]],
    ]),
  );
  expect((await usage.heat("all")).days).toEqual([
    { day: "2026-12-14", tokens: 50, sessions: 1, detail: { read: 0, written: 50, messages: 0 } },
    { day: "2026-12-15", tokens: 1700, sessions: 2, detail: { read: 0, written: 1700, messages: 3 } },
  ]);

  // Without its setting the second account has no tab, and the sum matches the tabs shown.
  state.second = null;
  expect((await usage.view("all", null)).days.at(-1)?.tokens).toBe(1300);
  expect((await usage.heat("all")).days.at(-1)?.tokens).toBe(1300);
});

it("puts child threads into the thread at the top, in its project, and orders projects by every tab's usage", async () => {
  const { usage, refresh } = await setup(
    [
      file(1, [{ hour: TODAY_10, tokens: 100, weighted: 1 }]),
      file(2, [{ hour: TODAY_10, tokens: 200, weighted: 1 }]),
      file(4, [{ hour: TODAY_10, tokens: 300, weighted: 1 }]),
      file(5, [{ hour: TODAY_10, tokens: 40, weighted: 1 }], { path: "/logs/projects/-Users-me-acme-api--claude-worktrees-x/5.jsonl" }),
      file(6, [{ hour: TODAY_10, tokens: 5000, weighted: 1 }], { path: "/logs/projects/-Users-me-elsewhere/6.jsonl" }),
      // On another tab.
      file(7, [{ hour: YESTERDAY_10, tokens: 900, weighted: 1 }], { provider: "codex" }),
    ],
    [
      thread("thr_top"),
      thread("thr_child", { parentThreadId: "thr_top" }),
      thread("thr_deep", { parentThreadId: "thr_child", projectId: "proj_api" }),
      thread("thr_old", { providerId: "codex", projectId: "proj_api" }),
    ],
    { thr_top: [sid(1)], thr_child: [sid(2)], thr_deep: [sid(4)], thr_old: [sid(7)] },
  );
  await refresh();
  const view = await usage.view("claude-code", null);
  expect(view.days.at(-1)?.sessions.map(({ id, tokens, count }) => [id, tokens, count])).toEqual([
    [`session:${sid(6)}`, 5000, 1],
    ["thread:thr_top", 600, 3],
    [`session:${sid(5)}`, 40, 1],
  ]);
  expect(new Map(view.entities.map(({ id, project }) => [id, project]))).toEqual(
    new Map([["thread:thr_top", "proj_web"], [`session:${sid(5)}`, "proj_api"], [`session:${sid(6)}`, "outside"]]),
  );
  expect(view.projects).toEqual([
    { id: "proj_api", name: "acme-api" },
    { id: "proj_web", name: "acme-web" },
    { id: "outside", name: "Вне bb" },
  ]);
  // The calendar still counts each thread.
  expect((await usage.heat("claude-code")).days.at(-1)?.sessions).toBe(5);
});

it("finds the project of a log by its folder, and does not take a neighbour with a longer name", () => {
  const of = (folder: string) => projectOfLog(`/logs/projects/${folder}/1.jsonl`, PROJECTS);
  expect(["-Users-me-acme-web", "-Users-me-acme-web--worktrees-a", "-Users-me-acme-web-old", "-Users-me"].map(of)).toEqual([
    "proj_web",
    "proj_web",
    "outside",
    "outside",
  ]);
  expect(projectOfLog("/codex/sessions/1.jsonl", PROJECTS)).toBe("outside");
});

it("lists a second account's folder from the start once it is set up, and maps its threads however old", async () => {
  const { usage, listings, state, refresh } = await setup(
    [secondFile(5, [{ hour: YESTERDAY_10, tokens: 400, weighted: 100 }])],
    [thread("thr_w", { providerId: "acp-second", updatedAt: NOW - 30 * 86_400_000 })],
    { thr_w: [sid(5)] },
  );
  await refresh();
  expect(listings.at(-1)).toEqual({ since: 0, second: null });
  expect((await usage.view("claude-code", null)).second).toBeNull();

  state.second = SECOND_ACCOUNT;
  await refresh();
  expect(listings.at(-1)).toEqual({ since: NOW - 3_600_000, second: { dir: "~/.claude-second", since: 0 } });
  expect((await usage.view("claude-second", null)).entities).toEqual([expect.objectContaining({ threadId: "thr_w" })]);

  await refresh();
  expect(listings.at(-1)?.second).toEqual({ dir: "~/.claude-second", since: NOW - 3_600_000 });
});

it("leaves the second account's limit and threads out while its bb provider is not named", async () => {
  const { usage, state, refresh } = await setup(
    [secondFile(5, [{ hour: TODAY_10, tokens: 400, weighted: 100 }])],
    [thread("thr_w", { providerId: "acp-second" })],
    { thr_w: [sid(5)] },
  );
  state.second = { ...SECOND_ACCOUNT, providerId: null };
  await refresh();

  expect(state.limitsAsked).toEqual(["claude-code", "codex"]);
  const view = await usage.view("claude-second", null);
  expect(view.entities).toEqual([expect.objectContaining({ id: `session:${sid(5)}`, threadId: null })]);
  expect(view.days.at(-1)).toMatchObject({ tokens: 400, pct: null });
});

it("reports a malformed second-account setting as the refresh's error, without its tab", async () => {
  const { usage, state, refresh } = await setup([file(1, [{ hour: TODAY_10, tokens: 10, weighted: 1 }])]);
  await refresh();
  const malformed = new Error("Папка второго аккаунта Claude Code в настройках — полный путь или путь от «~/».");
  state.second = malformed;
  await refresh();

  const view = await usage.view("claude-code", null);
  expect(view.second).toBeNull();
  expect(view.error).toBe(malformed.message);
  expect(view.days.at(-1)?.tokens).toBe(10);
});
