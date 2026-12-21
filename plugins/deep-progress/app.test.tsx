// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import type { Entry, Evidence, Report } from "./schema";

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
});
afterEach(cleanup);

const root: Entry = {
  id: "root",
  title: "Main task",
  parent: null,
  archived: false,
  hidden: false,
  state: "finished",
  start: 100,
  end: 200,
  turnBy: "task",
  workStart: 100,
  last: 200,
  message: "",
  messageAt: null,
  messageSeq: null,
  reason: "",
  action: "",
  actionAt: null,
  plan: [],
  planAt: null,
  planOld: false,
  questions: [],
  questionsSeq: null,
  estimate: null,
  background: [],
  waitingFor: [],
  stale: false,
  partial: false,
  deferred: false,
};
const data: Report = {
  at: 400,
  missing: 0,
  pending: 0,
  rows: [
    root,
    {
      ...root,
      parent: "root",
      id: "child",
      title: "Active task",
      state: "working",
      end: null,
      message: "Checking cases",
      messageAt: 300,
      messageSeq: 31,
      plan: [{ text: "Verify", status: "active" }],
      planAt: 250,
    },
    { ...root, parent: "root", id: "old", title: "Old task" },
  ],
};
const facts = (threadId: string): Evidence => ({
  id: threadId,
  at: 200,
  initial: { text: "Request " + threadId + "\n- Verify parser\n- Не трогать config.ts", seq: 1, at: 100, by: "user", cut: false, queued: false },
  requests: [{ text: "Also keep fractions", seq: 12, at: 150, by: "user", cut: false, queued: false }],
  scanned: { count: 3, complete: true },
  reply: { text: "Took the report", seq: 40, at: 190, after: "notice", notice: "отчёта дочерней ветки" },
  questions: { seq: 33, at: 180, titles: ["Where to store", "What after sign-in"] },
  edits: [{ file: "config.ts", kind: "update", seq: 7, at: 120, anchor: 1, nested: true, failed: false }],
  checks: [
    {
      name: "pytest",
      result: "ok",
      basis: "exit",
      code: 0,
      passed: 8,
      failed: null,
      part: false,
      piped: false,
      seq: 5,
      at: 150,
      anchor: 1,
      nested: false,
      afterEdit: true,
      afterCommand: false,
    },
  ],
  from: null,
  limited: false,
  incomplete: false,
});

async function openApp(rpc: object) {
  const app = await loadPluginApp(() => import("./app"));
  const action = app.threadActions[0].item({ thread: { id: "root" } } as never)!;
  const slot = renderSlot(app.appOverlays[0] as never, {} as never, { rpc } as never);
  await act(async () => {
    await action.run({} as never);
  });
  return (threadId: string, messageSeq: number) =>
    slot.navigateCalls.some(
      (call) => call.method === "toThread" && call.threadId === threadId && call.options?.messageSeq === messageSeq,
    );
}

test("selected thread only, drill down, stale data on retry and close", async () => {
  const progress = vi.fn(async (_input: { threadId: string; history?: boolean }) => data);
  await openApp({ progress });
  expect(screen.getByRole("dialog", { name: "Deep Progress" })).toBeTruthy();
  expect(progress.mock.calls[0][0]).toEqual({ threadId: "root", history: false });
  expect(screen.getByText("Verify", { selector: ".dp-brief" })).toBeTruthy();
  expect(screen.getByText("Шаг плана ·", { exact: false, selector: ".dp-source-tag" })).toBeTruthy();
  expect(screen.queryByText("Old task")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Active task · Работает" }));
  expect(screen.getByText(/Checking cases/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Остальные треды/ }));
  expect(screen.getByText("Old task")).toBeTruthy();
  await waitFor(() => expect(progress.mock.calls.at(-1)?.[0]).toEqual({ threadId: "root", history: true }));
  progress.mockRejectedValueOnce(Error("offline"));
  fireEvent.click(screen.getByRole("button", { name: "Обновить" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByText("Active task")).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("the agent's message opens at its own message", async () => {
  const opened = await openApp({ progress: async () => data });
  fireEvent.click(screen.getByRole("button", { name: "Active task · Работает" }));
  fireEvent.click(screen.getByTitle("Открыть это сообщение"));
  expect(opened("child", 31)).toBe(true);
});

test("AI needs an explicit request and shares the estimate only with the selected branch", async () => {
  const advise = vi.fn(async (_input: { threadId: string }) => ({
    advice: {
      range: { min: 2, max: 5 },
      confidence: "low",
      steps: [{ status: "next", text: "Сверить результаты" }],
      assessment: "Проверки ещё идут.",
      limited: false,
      at: data.at,
    },
  }));
  const child = { ...data.rows[1], plan: [], planAt: null };
  await openApp({
    progress: async () => ({ ...data, rows: [root, child] }),
    evidence: async ({ threadId }: { threadId: string }) => facts(threadId),
    advise,
  });
  fireEvent.click(screen.getByRole("button", { name: "Оценить с AI" }));
  expect(advise).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Оценить с Claude" }));
  expect(await screen.findByText("Осталось ≈ 2–5 мин")).toBeTruthy();
  expect(advise.mock.calls[0][0]).toEqual({ threadId: child.id, start: child.start, working: true });
  fireEvent.click(screen.getByRole("button", { name: "Готовность" }));
  expect(await screen.findByText("Request root")).toBeTruthy();
  expect(screen.queryByText("Проверки ещё идут.")).toBeNull();
  fireEvent.change(screen.getByLabelText("Тред для разбора"), { target: { value: child.id } });
  expect(await screen.findByText("Request child")).toBeTruthy();
  expect(screen.getByText("Проверки ещё идут.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Убрать" }));
  expect(screen.queryByText("Проверки ещё идут.")).toBeNull();
  expect(advise).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("readiness keeps bb status, the request, the agent's words, log facts and the forecast apart", async () => {
  const evidence = vi.fn(async ({ threadId }: { threadId: string; force?: boolean }) => facts(threadId));
  const opened = await openApp({ progress: async () => data, evidence });
  expect(evidence).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Готовность" }));
  expect(await screen.findByText("Request root")).toBeTruthy();
  for (const [title, tag] of [
    ["Статус хода", "bb"],
    ["Запрос", "сообщения"],
    ["Слова агента", "агент"],
    ["Факты журнала", "журнал"],
    ["Прогноз", "оценка"],
  ])
    expect(screen.getByRole("heading", { name: new RegExp("^" + title) }).querySelector("em")?.textContent).toBe(tag);
  expect(screen.getByText("Последнее уточнение", { exact: false })).toBeTruthy();
  expect(screen.getByText("Запрет")).toBeTruthy();
  expect(screen.getByText(/Изменён config.ts. Проверь, не нарушен ли запрет/)).toBeTruthy();
  expect(screen.getByText("Where to store")).toBeTruthy();
  expect(screen.getByText(/после отчёта дочерней ветки/)).toBeTruthy();
  expect(screen.getByText("После проверки были правки")).toBeTruthy();
  expect(screen.getByText("После последней проверки были правки.")).toBeTruthy();
  expect(screen.getByText("Правка субагента")).toBeTruthy();
  expect(screen.getAllByText("До последнего запроса")).toHaveLength(2);
  expect(screen.getByText(/по выводу пройдено 8/)).toBeTruthy();
  expect(screen.queryByText(/выполнен[оа]?$/)).toBeNull();
  const options = Array.from(screen.getByLabelText("Тред для разбора").querySelectorAll("option"), (o) => o.textContent);
  expect(options[1]).toContain("Active task · Работает");
  fireEvent.click(screen.getByTitle("Открыть сообщение с вопросами"));
  expect(opened("root", 33)).toBe(true);
});

test("reads evidence on demand and can move from a quiet parent to a working child", async () => {
  const evidence = vi.fn(async ({ threadId }: { threadId: string; force?: boolean }) => facts(threadId));
  await openApp({ progress: async () => data, evidence });
  fireEvent.click(screen.getByRole("button", { name: "Готовность" }));
  expect(await screen.findByText("Request root")).toBeTruthy();
  expect(evidence.mock.calls[0][0]).toEqual({ threadId: "root", force: false });
  fireEvent.click(screen.getByRole("button", { name: /Active task/ }));
  expect(await screen.findByText("Request child")).toBeTruthy();
  expect(screen.queryByText("Request root")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Обновить" }));
  await waitFor(() => expect(evidence.mock.calls.at(-1)?.[0]).toEqual({ threadId: "child", force: true }));
  fireEvent.click(screen.getAllByRole("button", { name: /К сообщению перед событием/ })[0]);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
