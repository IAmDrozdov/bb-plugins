// @vitest-environment jsdom
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, test } from "vitest";
import { plural, when } from "../card";
import type { Overview } from "../schema";

let app: Awaited<ReturnType<typeof loadPluginApp>>;
beforeAll(async () => {
  app = await loadPluginApp(() => import("../app"));
});
afterEach(cleanup);

const thread = (id: string, title: string, cpu = 0): Overview["threads"][number] => ({ id, title, depth: 0, running: true, cpu, jobs: cpu > 0 ? [{ pid: 7, startedAt: "x", name: "test.py", count: 2, cpu, app: false, busy: true }] : [] });
const empty: Overview = { processes: true, cores: 8, cpu: 0, threads: [], idle: [], schedules: [], pausedSchedules: [], schedulesProblem: null, quietSince: null, paused: [], problem: null };

function show(view: Overview, game: { since: number; game: string | null; changes: number } | null = null) {
  const calls: [string, unknown][] = [];
  const answer = (name: string, value: unknown) => (input: unknown) => {
    calls.push([name, input]);
    return value;
  };
  const footer = app.experimentalSidebarFooterItems.find((item) => item.id === "pause")!;
  if (footer.kind !== "disclosure") throw new Error("not a card");
  const slot = renderSlot(footer, { dismiss: () => undefined }, {
    rpc: { overview: () => view, state: () => ({ on: false, still: false }), relief_state: () => ({ game: null, on: game, busy: false }), relief_undo: answer("relief_undo", { started: true }), pause: answer("pause", { paused: 1, failed: [] }), resume: answer("resume", { resuming: 1 }), endProcess: answer("endProcess", { ended: true }), schedule: answer("schedule", null) },
  });
  return { slot, calls };
}

test("pauses everything at once, or only what stays ticked", async () => {
  const { slot, calls } = show({ ...empty, threads: [thread("thr_aaaa", "First", 90), thread("thr_bbbb", "Second")] });
  fireEvent.click(await slot.findByRole("button", { name: "Поставить всё на паузу" }));
  await waitFor(() => expect(calls).toEqual([["pause", { threadIds: ["thr_aaaa", "thr_bbbb"], scheduleIds: [], everything: true }]]));
  fireEvent.click(slot.getByRole("checkbox", { name: "Second" }));
  fireEvent.click(await slot.findByRole("button", { name: "Поставить на паузу: 1" }));
  await waitFor(() => expect(calls[1]).toEqual(["pause", { threadIds: ["thr_aaaa"], scheduleIds: [], everything: false }]));
});

test("ends one process by its pid and start", async () => {
  const { slot, calls } = show({ ...empty, threads: [thread("thr_aaaa", "First", 90)] });
  fireEvent.click(await slot.findByRole("button", { name: "Процессы: First" }));
  fireEvent.click(slot.getByRole("button", { name: "Завершить test.py" }));
  await waitFor(() => expect(calls).toEqual([["endProcess", { threadId: "thr_aaaa", pid: 7, startedAt: "x" }]]));
});

test("shows what is on pause and sends one thread or all of them on", async () => {
  const { slot, calls } = show({ ...empty, quietSince: 1, paused: [{ id: "thr_aaaa", title: "First", pausedAt: 1, wasRunning: true, ended: [], resuming: false, error: null }] });
  fireEvent.click(await slot.findByRole("button", { name: "Продолжить" }));
  fireEvent.click(slot.getByRole("button", { name: "Продолжить всё" }));
  await waitFor(() => expect(calls).toEqual([["resume", { threadIds: ["thr_aaaa"] }], ["resume", { threadIds: null }]]));
  expect(slot.queryByText("Всё тихо")).toBeNull();
});

test("counts in Russian", () => {
  expect([1, 2, 5, 11, 21, 112].map((count) => plural(count, "ядра", "ядер", "ядер"))).toEqual(["1 ядра", "2 ядер", "5 ядер", "11 ядер", "21 ядра", "112 ядер"]);
});

test("an automation is paused with the rest, and one without its tick makes it a pause of the chosen", async () => {
  const { slot, calls } = show({ ...empty, threads: [thread("thr_aaaa", "First")], schedules: [{ id: "auto_1", projectId: "p", name: "Nightly", nextRunAt: 5 }] });
  fireEvent.click(await slot.findByRole("button", { name: "Поставить всё на паузу" }));
  await waitFor(() => expect(calls).toEqual([["pause", { threadIds: ["thr_aaaa"], scheduleIds: ["auto_1"], everything: true }]]));
  fireEvent.click(slot.getByRole("checkbox", { name: "Nightly" }));
  fireEvent.click(await slot.findByRole("button", { name: "Поставить на паузу: 1" }));
  await waitFor(() => expect(calls[1]).toEqual(["pause", { threadIds: ["thr_aaaa"], scheduleIds: [], everything: false }]));
});

test("a paused automation goes on, and a missed one is run or taken off the list only by its own button", async () => {
  const row = (id: string, name: string, missed: boolean) => ({ id, projectId: "p", name, runAt: 1, missed, error: null });
  const { slot, calls } = show({ ...empty, pausedSchedules: [row("auto_1", "Ahead", false), row("auto_2", "Missed", true)] });
  fireEvent.click(await slot.findByRole("button", { name: "Продолжить" }));
  fireEvent.click(slot.getByRole("button", { name: "Запустить" }));
  const forget = slot.getByRole("button", { name: "Убрать из списка: Missed" }) as HTMLButtonElement;
  expect(forget.disabled).toBe(true);
  await waitFor(() => expect(forget.disabled).toBe(false));
  fireEvent.click(forget);
  await waitFor(() => expect(calls.map(([, input]) => input)).toEqual([{ id: "auto_1", action: "resume" }, { id: "auto_2", action: "run" }, { id: "auto_2", action: "forget" }]));
  cleanup();
  const alone = show({ ...empty, pausedSchedules: [row("auto_2", "Missed", true)] });
  await alone.slot.findByRole("button", { name: "Запустить" });
  expect(alone.slot.queryByRole("button", { name: "Продолжить всё" })).toBeNull();
});

test("names the day only when it is another one", () => {
  const at = new Date(2026, 11, 25, 20, 5).getTime();
  expect(when(at, new Date(2026, 11, 25, 1).getTime())).toBe("в 20:05");
  expect(when(at, new Date(2026, 11, 24, 23).getTime())).toMatch(/^25 дек\.?, 20:05$/);
});

test("the game mode is shown first and goes back as a whole", async () => {
  const { slot, calls } = show(empty, { since: 1, game: "Acme Quest", changes: 3 });
  fireEvent.click(await slot.findByRole("button", { name: "Вернуть всё" }));
  await waitFor(() => expect(calls).toEqual([["relief_undo", { ids: null }]]));
  expect(slot.getByText(/Изменено: 3/)).toBeTruthy();
});
