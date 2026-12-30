// @vitest-environment jsdom
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, test } from "vitest";
import { lasted, plural, when } from "../card";
import type { Overview } from "../schema";

let app: Awaited<ReturnType<typeof loadPluginApp>>;
beforeAll(async () => {
  app = await loadPluginApp(() => import("../app"));
});
afterEach(cleanup);

type Thread = Overview["threads"][number];
const thread = (id: string, title: string, cpu = 0, over: Partial<Thread> = {}): Thread => ({ id, title, depth: 0, state: "running", since: null, cpu, jobs: cpu > 0 ? [{ pid: 7, startedAt: "x", name: "test.py", count: 2, cpu, app: false, busy: true }] : [], error: null, ...over });
const empty: Overview = { processes: true, cores: 8, cpu: 0, waiting: [], threads: [], idle: [], schedules: [], pausedSchedules: [], schedulesProblem: null, quietSince: null, problem: null };

const asks = (id: string, title: string, stoppable: boolean, over: Partial<Thread> = {}) => ({ ...thread(id, title, 0, { state: "waiting", ...over }), stoppable });

interface Given {
  game?: { since: number; game: string | null; changes: number } | null;
  pause?: () => Promise<unknown>;
  sidebar?: Partial<PluginSidebarThread>[];
  /** Which threads end on a form. */
  forms?: string[];
}
function show(view: Overview, { game = null, pause = async () => ({ paused: 1, failed: [] }), sidebar = [], forms = [] }: Given = {}) {
  const calls: [string, unknown][] = [];
  const answer = (name: string, value: () => unknown) => (input: unknown) => {
    calls.push([name, input]);
    return value();
  };
  const footer = app.experimentalSidebarFooterItems.find((item) => item.id === "threads")!;
  if (footer.kind !== "disclosure") throw new Error("not a card");
  const read: unknown[] = [];
  const slot = renderSlot(footer, { dismiss: () => undefined }, {
    sidebarThreads: { threads: sidebar as PluginSidebarThread[] },
    rpc: { overview: (input: unknown) => (read.push(input), view), asking: () => forms, state: () => ({ on: false, still: false }), relief_state: () => ({ game: null, on: game, busy: false }), relief_undo: answer("relief_undo", () => ({ started: true })), pause: answer("pause", pause), resume: answer("resume", () => ({ resuming: 1 })), endProcess: answer("endProcess", () => ({ ended: true })), schedule: answer("schedule", () => null) },
  });
  return { slot, calls, read };
}

test("a click on the state of a row pauses that thread only, and shows it before the server is done", async () => {
  let done: (value: unknown) => void = () => undefined;
  const { slot, calls } = show({ ...empty, threads: [thread("thr_aaaa", "First", 90), thread("thr_bbbb", "Second")] }, { pause: () => new Promise((resolve) => (done = resolve)) });
  expect(await slot.findByText("Сейчас работает: 2")).toBeTruthy();
  fireEvent.click(slot.getByRole("button", { name: "Поставить на паузу: First" }));
  const back = (await slot.findByRole("button", { name: "Продолжить: First" })) as HTMLButtonElement;
  expect(back.disabled).toBe(true);
  expect(slot.getByText("Сейчас работает: 1")).toBeTruthy();
  expect(calls).toEqual([["pause", { threadIds: ["thr_aaaa"], scheduleIds: [], everything: false }]]);
  // This server never says it is on pause: the row tells what is so.
  done({ paused: 0, failed: [] });
  await slot.findByRole("button", { name: "Поставить на паузу: First" });
});

test("everything is paused with its automations, one on pause already is left as it is", async () => {
  const { slot, calls } = show({ ...empty, threads: [thread("thr_aaaa", "First"), thread("thr_bbbb", "Second", 0, { state: "paused" })], schedules: [{ id: "auto_1", projectId: "p", name: "Nightly", nextRunAt: 5 }] });
  fireEvent.click(await slot.findByRole("button", { name: "Всё на паузу" }));
  await waitFor(() => expect(calls).toEqual([["pause", { threadIds: ["thr_aaaa"], scheduleIds: ["auto_1"], everything: true }]]));
});

test("sends one thread or all of them on", async () => {
  const { slot, calls } = show({ ...empty, quietSince: 1, threads: [thread("thr_aaaa", "First", 0, { state: "paused", error: "no folder" })] });
  fireEvent.click(await slot.findByRole("button", { name: "Продолжить: First" }));
  fireEvent.click(slot.getByRole("button", { name: "Продолжить всё" }));
  await waitFor(() => expect(calls).toEqual([["resume", { threadIds: ["thr_aaaa"] }], ["resume", { threadIds: null }]]));
  expect(slot.getByRole("alert").textContent).toBe("no folder");
});

test("the header tells apart quiet, a thread on pause and a thread that waits for the user", async () => {
  expect(await show(empty).slot.findByText("Всё тихо")).toBeTruthy();
  cleanup();
  // One thread on pause is not everything: the automations still run.
  const paused = show({ ...empty, threads: [thread("thr_aaaa", "First", 0, { state: "paused" })] }).slot;
  expect(await paused.findByText("На паузе: 1")).toBeTruthy();
  expect(paused.getByRole("button", { name: "Всё на паузу" })).toBeTruthy();
  cleanup();
  const waits = show({ ...empty, waiting: [asks("thr_aaaa", "First", true)] }).slot;
  expect(await waits.findByText("Ждут вас: 1")).toBeTruthy();
  expect(waits.getByText("ждёт вас")).toBeTruthy();
  expect(waits.getByText("Всё тихо")).toBeTruthy();
});

test("a thread that ended on a form is told to the server with those that asked, and opens on a click", async () => {
  const quiet = { status: "idle", runtimeStatus: "idle", indicator: "none", activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 }, hasPendingInteraction: false, isArchived: false, isHidden: false, latestAttentionAt: 1, experimental_statusChangedAt: 1 } as const;
  const sidebar = [{ ...quiet, id: "thr_form" }, { ...quiet, id: "thr_done" }, { ...quiet, id: "thr_asks", status: "active", hasPendingInteraction: true } as const];
  const { slot, read } = show({ ...empty, waiting: [asks("thr_form", "Form", false, { since: Date.now() - 2 * 86_400_000 })] }, { sidebar, forms: ["thr_form"] });
  await waitFor(() => expect(read.at(-1)).toEqual({ working: ["thr_asks"], waiting: ["thr_asks", "thr_form"] }));
  expect(await slot.findByText("2 д")).toBeTruthy();
  expect(slot.getByRole("button", { name: "Form" })).toBeTruthy();
});

test("a pause has a button only where something runs, and «Всё на паузу» leaves a form alone", async () => {
  const { slot, calls } = show({ ...empty, waiting: [asks("thr_asks", "Asks", true), asks("thr_form", "Form", false)], threads: [thread("thr_aaaa", "First")] });
  expect(await slot.findByText("Ждут вас: 2")).toBeTruthy();
  expect(slot.getByText("Сейчас работает: 1")).toBeTruthy();
  expect(slot.getByRole("button", { name: "Поставить на паузу: Asks" })).toBeTruthy();
  expect(slot.queryByRole("button", { name: "Поставить на паузу: Form" })).toBeNull();
  fireEvent.click(slot.getByRole("button", { name: "Всё на паузу" }));
  await waitFor(() => expect(calls).toEqual([["pause", { threadIds: ["thr_asks", "thr_aaaa"], scheduleIds: [], everything: true }]]));
});

test("a second click while everything is being stopped does not take the pause off again", async () => {
  const view: Overview = { ...empty, threads: [thread("thr_aaaa", "First")] };
  let done: (value: unknown) => void = () => undefined;
  const { slot, calls } = show(view, { pause: () => new Promise((resolve) => (done = resolve)) });
  fireEvent.click(await slot.findByRole("button", { name: "Всё на паузу" }));
  // The server is on pause already, its stops are not over.
  view.quietSince = 1;
  expect(((await slot.findByRole("button", { name: "Останавливаю…" })) as HTMLButtonElement).disabled).toBe(true);
  done({ paused: 1, failed: [] });
  await slot.findByRole("button", { name: "Продолжить всё" });
  expect(calls).toHaveLength(1);
});

test("ends one process by its pid and start", async () => {
  const { slot, calls } = show({ ...empty, threads: [thread("thr_aaaa", "First", 90)] });
  fireEvent.click(await slot.findByRole("button", { name: "Процессы: First" }));
  fireEvent.click(slot.getByRole("button", { name: "Завершить test.py" }));
  await waitFor(() => expect(calls).toEqual([["endProcess", { threadId: "thr_aaaa", pid: 7, startedAt: "x" }]]));
});

test("an automation is paused by itself and goes on by itself", async () => {
  const { slot, calls } = show({ ...empty, schedules: [{ id: "auto_1", projectId: "p", name: "Nightly", nextRunAt: 5 }], pausedSchedules: [{ id: "auto_2", projectId: "p", name: "Ahead", runAt: 1, missed: false, error: null }] });
  fireEvent.click(await slot.findByRole("button", { name: "По расписанию: 2 · на паузе 1" }));
  fireEvent.click(slot.getByRole("button", { name: "Поставить на паузу: Nightly" }));
  fireEvent.click(slot.getByRole("button", { name: "Продолжить: Ahead" }));
  await waitFor(() => expect(calls).toEqual([["pause", { threadIds: [], scheduleIds: ["auto_1"], everything: false }], ["schedule", { id: "auto_2", action: "resume" }]]));
});

test("a missed automation opens the list, and is run or taken off it only by its own button", async () => {
  const { slot, calls } = show({ ...empty, pausedSchedules: [{ id: "auto_2", projectId: "p", name: "Missed", runAt: 1, missed: true, error: null }] });
  fireEvent.click(await slot.findByRole("button", { name: "Запустить" }));
  const forget = slot.getByRole("button", { name: "Убрать из списка: Missed" }) as HTMLButtonElement;
  expect(forget.disabled).toBe(true);
  await waitFor(() => expect(forget.disabled).toBe(false));
  fireEvent.click(forget);
  await waitFor(() => expect(calls.map(([, input]) => input)).toEqual([{ id: "auto_2", action: "run" }, { id: "auto_2", action: "forget" }]));
  expect(slot.queryByRole("button", { name: "Продолжить: Missed" })).toBeNull();
});

test("counts in Russian", () => {
  expect([1, 2, 5, 11, 21, 112].map((count) => plural(count, "ядра", "ядер", "ядер"))).toEqual(["1 ядра", "2 ядер", "5 ядер", "11 ядер", "21 ядра", "112 ядер"]);
});

test("names the day only when it is another one, and rounds how long a thread works down", () => {
  const at = new Date(2026, 11, 25, 20, 5).getTime();
  expect(when(at, new Date(2026, 11, 25, 1).getTime())).toBe("в 20:05");
  expect(when(at, new Date(2026, 11, 24, 23).getTime())).toMatch(/^25 дек\.?, 20:05$/);
  expect([0, 59_999, 60_000, 3_599_999, 3_600_000, 86_399_999, 86_400_000].map((ms) => lasted(at, at + ms))).toEqual(["сейчас", "сейчас", "1 мин", "59 мин", "1 ч", "23 ч", "1 д"]);
});

test("the game mode is shown first and goes back as a whole", async () => {
  const { slot, calls } = show(empty, { game: { since: 1, game: "Acme Quest", changes: 3 } });
  fireEvent.click(await slot.findByRole("button", { name: "Вернуть всё" }));
  await waitFor(() => expect(calls).toEqual([["relief_undo", { ids: null }]]));
  expect(slot.getByText(/Изменено: 3/)).toBeTruthy();
});
