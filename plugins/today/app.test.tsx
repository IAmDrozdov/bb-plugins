// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, expect, it, vi } from "vitest";
import type { PrFix, PullRequest, PullRequests, ReportRun, Todo } from "./server";

const TODAY = "2026-12-14";

const pullRequest: PullRequest = {
  repo: "acme/mono",
  number: 41,
  title: "Fix the login form",
  url: "https://github.com/acme/mono/pull/41",
  draft: true,
  base: "main",
  updatedAt: new Date().toISOString(),
  review: "changes-requested",
  checks: "failing",
  conflicts: false,
};

function standup(overrides: Partial<ReportRun>): ReportRun {
  return {
    day: TODAY,
    status: "running",
    threadId: "thr_1",
    startedAt: Date.now(),
    finishedAt: null,
    waiting: false,
    text: null,
    error: null,
    ...overrides,
  };
}
const todo = (id: string, title: string, overrides: Partial<Todo> = {}): Todo => ({
  id,
  title,
  done: false,
  day: TODAY,
  doneDay: null,
  ...overrides,
});

interface Initial {
  /** The tab of the todos-and-reports card to open first. */
  tab?: string;
  todos?: Todo[];
  standup?: ReportRun | null;
  prs?: Pick<PullRequests, "prs" | "total" | "fetchedAt" | "error"> & Partial<PullRequests>;
  secondTitle?: string | null;
  /** Replaces the default `prs_fix`, to hold the server's answer back or make it fail. */
  startFix?: () => Promise<{ fix: PrFix }>;
  /** Runs before the default `prs_set_repo_hidden`, to delay the write or make it fail. */
  beforeSetRepoHidden?: (repo: string) => Promise<void>;
  /** Replaces the default `todos_set_done`, to hold the server's answer back. */
  setDone?: () => Promise<Todo>;
}

async function render(initial: Initial = {}) {
  const state = {
    todos: initial.todos ?? [],
    standup: initial.standup ?? null,
    /** The second report's name in the settings; null when there is none. */
    secondTitle: initial.secondTitle === undefined ? "Итоги" : initial.secondTitle,
    secondReport: null as ReportRun | null,
    prs: {
      prs: [],
      total: 0,
      fetchedAt: Date.now(),
      error: null,
      hiddenRepos: [],
      fixes: [],
      fixProjects: { "acme/mono": "Acme web" },
      ...initial.prs,
    } as PullRequests,
    /** While set, a todo read keeps what it saw and answers only when this resolves. */
    listGate: null as Promise<void> | null,
  };
  const app = await loadPluginApp(() => import("./app"));
  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    {
      rpc: {
        todos_list: async ({ day }: { day: string | null }) => {
          const shown = day ?? TODAY;
          const seen = {
            today: TODAY,
            day: shown,
            todos: state.todos.filter((item) => item.day <= shown && (item.doneDay === null || item.doneDay >= shown)),
          };
          if (state.listGate !== null) await state.listGate;
          return seen;
        },
        todos_add: ({ title, day }: { title: string; day: string | null }) => {
          const added = todo(`t${state.todos.length + 1}`, title, { day: day ?? TODAY });
          state.todos = [...state.todos, added];
          return added;
        },
        todos_set_done:
          initial.setDone ??
          (({ id, done, day }: { id: string; done: boolean; day: string | null }) => {
            state.todos = state.todos.map((item) =>
              item.id === id ? { ...item, done, doneDay: done ? (day ?? TODAY) : null } : item,
            );
            return state.todos.find((item) => item.id === id);
          }),
        todos_remove: ({ id }: { id: string }) => {
          state.todos = state.todos.filter((item) => item.id !== id);
          return { removed: true };
        },
        standup_get: () => ({ standup: state.standup }),
        standup_run: () => {
          state.standup = standup({ threadId: `thr_${Number(state.standup?.threadId.slice(4) ?? 0) + 1}` });
          return { standup: state.standup };
        },
        second_report_get: () => ({ title: state.secondTitle, report: state.secondReport }),
        second_report_run: () => {
          state.secondReport = standup({ threadId: "thr_report" });
          return { report: state.secondReport };
        },
        prs_list: () => state.prs,
        prs_fix:
          initial.startFix ??
          (({ url }: { url: string }) => {
            const fix: PrFix = { url, threadId: "thr_fix", state: "working" };
            state.prs = { ...state.prs, fixes: [fix] };
            return { fix };
          }),
        prs_set_repo_hidden: async ({ repo, hidden }: { repo: string; hidden: boolean }) => {
          await initial.beforeSetRepoHidden?.(repo);
          const rest = state.prs.hiddenRepos.filter((name) => name !== repo);
          state.prs = { ...state.prs, hiddenRepos: hidden ? [...rest, repo].sort() : rest };
          return { hiddenRepos: state.prs.hiddenRepos };
        },
      },
    } as never,
  );
  if (initial.tab) fireEvent.click(await slot.findByRole("tab", { name: initial.tab }));
  const calls = (method: string) => slot.inspection.rpcCalls.filter((call) => call.method === method);
  return { app, slot, state, calls };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

it("registers one navigation page", async () => {
  const { app } = await render();

  expect(app.navPanels.map((panel) => [panel.id, panel.title, panel.path])).toEqual([["today", "Dashboard", "today"]]);
});

it("puts todos and the standup in tabs of one card that folds whole and keeps its state after a reload", async () => {
  const first = await render();
  await first.slot.findByRole("textbox", { name: "Новая задача" });
  expect(first.slot.queryByRole("button", { name: "Собрать стендап" })).toBeNull();

  fireEvent.click(first.slot.getByRole("tab", { name: "Стендап" }));
  await first.slot.findByRole("button", { name: "Собрать стендап" });
  expect(first.slot.queryByRole("textbox", { name: "Новая задача" })).toBeNull();

  fireEvent.click(first.slot.getByRole("button", { name: "Свернуть «Задачи и отчёты»" }));
  expect(first.slot.queryByRole("button", { name: "Собрать стендап" })).toBeNull();
  cleanup();

  const second = await render();
  await second.slot.findByRole("button", { name: "Развернуть «Задачи и отчёты»" });
  expect(second.slot.queryByRole("button", { name: "Собрать стендап" })).toBeNull();
  expect(second.slot.getByRole("button", { name: "Свернуть «Мои PR»" })).toBeTruthy();

  // A tab clicked on a folded card opens the card on that tab.
  fireEvent.click(second.slot.getByRole("tab", { name: "Задачи на день" }));
  await second.slot.findByRole("textbox", { name: "Новая задача" });
});

/** The PR card folded, sitting 640px below the top of the page. */
async function foldedPrCardLow() {
  localStorage.setItem("today.collapsed.Мои PR", "1");
  const { slot } = await render();
  const scroller = slot.getByTestId("page-scroller");
  const card = slot.getByRole("region", { name: "Мои PR" });
  vi.spyOn(card, "getBoundingClientRect").mockReturnValue({ top: 640 } as DOMRect);
  const scrollTo = vi.fn();
  scroller.scrollTo = scrollTo as never;
  return { slot, scroller, scrollTo };
}

it("lifts a folded card to the top of the page first and unfolds it once the scroll ends", async () => {
  const { slot, scroller, scrollTo } = await foldedPrCardLow();
  const unfold = slot.getByRole("button", { name: "Развернуть «Мои PR»" });
  fireEvent.click(unfold);
  expect(scrollTo).toHaveBeenCalledWith({ top: 640, behavior: "smooth" });
  // Still folded while it rises; a second click meanwhile neither scrolls again nor folds it back.
  fireEvent.click(unfold);
  expect(scrollTo).toHaveBeenCalledTimes(1);
  expect(unfold.getAttribute("aria-expanded")).toBe("false");
  fireEvent(scroller, new Event("scrollend"));
  await slot.findByRole("button", { name: "Свернуть «Мои PR»" });
});

it("unfolds the card even when the scroll never reports its end", async () => {
  const { slot } = await foldedPrCardLow();
  fireEvent.click(slot.getByRole("button", { name: "Развернуть «Мои PR»" }));
  await slot.findByRole("button", { name: "Свернуть «Мои PR»" }, { timeout: 2000 });
});

it("jumps without animation and unfolds at once when the system asks for reduced motion", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }));
  try {
    const { slot, scroller, scrollTo } = await foldedPrCardLow();
    fireEvent.click(slot.getByRole("button", { name: "Развернуть «Мои PR»" }));
    expect(scrollTo).not.toHaveBeenCalled();
    expect(scroller.scrollTop).toBe(640);
    expect(slot.getByRole("button", { name: "Свернуть «Мои PR»" })).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("unfolds a card already at the top of the page in place, without scrolling", async () => {
  localStorage.setItem("today.collapsed.Мои PR", "1");
  const { slot } = await render();
  const scrollTo = vi.fn();
  slot.getByTestId("page-scroller").scrollTo = scrollTo as never;
  fireEvent.click(slot.getByRole("button", { name: "Развернуть «Мои PR»" }));
  expect(scrollTo).not.toHaveBeenCalled();
  expect(slot.getByRole("button", { name: "Свернуть «Мои PR»" })).toBeTruthy();
});

it("shows an empty standup window that runs the standup on click and fills with its text", async () => {
  const { slot, state, calls } = await render({ tab: "Стендап" });

  const button = await slot.findByRole("button", { name: "Собрать стендап" });
  expect(calls("standup_run")).toHaveLength(0);

  fireEvent.click(button);
  await slot.findByText(/Собираю стендап/);
  expect(calls("standup_run").map((call) => call.input)).toEqual([{ restart: false }]);

  state.standup = standup({ status: "done", finishedAt: Date.now(), text: "Вчера: закрыл TASK-104" });
  await slot.behavior.emitRealtime("standup-changed", null);

  await slot.findByText(/Вчера: закрыл TASK-104/);
  expect(slot.queryByText(/Собираю стендап/)).toBeNull();
});

it("has no second tab until the settings name a second report", async () => {
  const { slot } = await render({ secondTitle: null });
  await slot.findByText("Мои PR");
  expect(slot.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(expect.arrayContaining(["Задачи на день", "Стендап"]));
  expect(slot.queryByRole("tab", { name: "Итоги" })).toBeNull();
});

it("starts the second report on demand and keeps its replies separate across tab switches", async () => {
  const daily = standup({ status: "done", finishedAt: Date.now(), text: "Готовый стендап" });
  const { slot, state, calls } = await render({ tab: "Итоги", standup: daily });
  const panel = within(slot.getByRole("tabpanel", { name: "Итоги" }));
  const button = await panel.findByRole("button", { name: "Собрать отчёт «Итоги»" });
  expect(calls("second_report_run")).toHaveLength(0);
  fireEvent.click(button);
  await panel.findByText(/Собираю отчёт «Итоги»/);
  expect(calls("second_report_run").map((call) => call.input)).toEqual([{ restart: false }]);

  fireEvent.click(slot.getByRole("tab", { name: "Стендап" }));
  state.secondReport = standup({ threadId: "thr_report", status: "done", finishedAt: Date.now(), text: "Сделано: вход" });
  await slot.behavior.emitRealtime("second-report-changed", null);
  const dailyPanel = within(slot.getByRole("tabpanel", { name: "Стендап" }));
  await dailyPanel.findByText("Готовый стендап");
  expect(dailyPanel.queryByText("Сделано: вход")).toBeNull();

  fireEvent.click(slot.getByRole("tab", { name: "Итоги" }));
  await panel.findByText("Сделано: вход");
  expect(panel.queryByText("Готовый стендап")).toBeNull();
  expect(calls("standup_run")).toHaveLength(0);
});

it("re-reads a running standup on a timer, so a missed signal does not leave it spinning", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const { slot, state, calls } = await render({ standup: standup({}) });
  await slot.findByText(/Собираю стендап/);
  const reads = calls("standup_get").length;

  state.standup = standup({ status: "done", finishedAt: Date.now(), text: "готово без сигнала" });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });

  await slot.findByText(/готово без сигнала/);
  expect(calls("standup_get").length).toBeGreaterThan(reads);
});

it("opens the standup thread when it waits for an answer", async () => {
  const { slot } = await render({ tab: "Стендап", standup: standup({ waiting: true }) });

  fireEvent.click(await slot.findByRole("button", { name: "Открыть тред" }));

  expect(slot.inspection.navigateCalls).toContainEqual(
    expect.objectContaining({ method: "toThread", threadId: "thr_1" }),
  );
  expect(slot.queryByRole("button", { name: "Начать заново" })).toBeNull();
});

it("offers to start over only when a run has been going for too long", async () => {
  const { slot, calls } = await render({ tab: "Стендап", standup: standup({ startedAt: Date.now() - 4 * 60_000 }) });

  fireEvent.click(await slot.findByRole("button", { name: "Начать заново" }));

  await waitFor(() => expect(calls("standup_run").map((call) => call.input)).toEqual([{ restart: true }]));
});

it("shows why the standup failed and repeats it", async () => {
  const { slot, calls } = await render({ tab: "Стендап", standup: standup({ status: "failed", error: "rate limited" }) });

  await slot.findByText("rate limited");
  fireEvent.click(slot.getByRole("button", { name: "Повторить" }));

  await waitFor(() => expect(calls("standup_run")).toHaveLength(1));
});

it("allows cancelling a removal before the server sees it", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { slot, calls } = await render({ todos: [todo("t1", "купить хлеб", { day: TODAY })] });
  const remove = async () => {
    const trigger = await slot.findByRole("button", { name: "Действия: купить хлеб" });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(trigger);
    fireEvent.click(await slot.findByRole("menuitem", { name: "Удалить" }));
  };
  await remove();
  fireEvent.click(await slot.findByRole("button", { name: "Отменить" }));
  await act(async () => vi.advanceTimersByTimeAsync(6500));
  expect(calls("todos_remove")).toHaveLength(0);
  await remove();
  await act(async () => vi.advanceTimersByTimeAsync(6500));
  expect(calls("todos_remove").map(call => call.input)).toEqual([{ id: "t1" }]);
});

it("adds a todo and marks one carried over from an earlier day", async () => {
  const { slot, calls } = await render({ todos: [todo("t1", "дописать отчёт", { day: "2026-12-11" })] });

  await slot.findByText("дописать отчёт");
  slot.getByText("с 11 дек.");

  fireEvent.change(slot.getByLabelText("Новая задача"), { target: { value: "  ревью PR  " } });
  fireEvent.click(slot.getByRole("button", { name: "Добавить" }));

  await slot.findByText("ревью PR");
  expect(calls("todos_add")[0]?.input).toEqual({ title: "ревью PR", day: null });
  slot.getByText("0 из 2 сделано");
});

const YESTERDAY = "2026-12-13";
const threeDays = () => [
  todo("t1", "созвон с командой", { day: YESTERDAY, done: true, doneDay: YESTERDAY }),
  todo("t2", "дописать отчёт", { day: YESTERDAY }),
  todo("t3", "ревью PR", { day: TODAY }),
];
const day = (slot: Awaited<ReturnType<typeof render>>["slot"]) => slot.getByTestId("todos-day").textContent;

it("steps back to yesterday with the arrow, shows that day's list, and comes back", async () => {
  const { slot, calls } = await render({ todos: threeDays() });
  await slot.findByText("ревью PR");
  expect(day(slot)).toBe("Сегодня");
  expect(slot.queryByText("созвон с командой")).toBeNull();
  expect((slot.getByRole("button", { name: "Следующий день" }) as HTMLButtonElement).disabled).toBe(true);
  expect(slot.queryByRole("button", { name: "Сегодня" })).toBeNull();

  fireEvent.click(slot.getByRole("button", { name: "Предыдущий день" }));

  await slot.findByText("созвон с командой");
  expect(calls("todos_list").at(-1)?.input).toEqual({ day: YESTERDAY });
  expect(day(slot)).toBe("Вчера, 13 дек.");
  slot.getByText("1 из 2 сделано");
  slot.getByLabelText("Вернуть в работу: созвон с командой");
  slot.getByLabelText("Отметить сделанной: дописать отчёт");
  expect(slot.queryByText("ревью PR")).toBeNull();

  fireEvent.click(slot.getByRole("button", { name: "Следующий день" }));

  await slot.findByText("ревью PR");
  expect(calls("todos_list").at(-1)?.input).toEqual({ day: null });
  expect(day(slot)).toBe("Сегодня");
  slot.getByText("0 из 2 сделано");
});

it("goes further back a day at a time and returns with the today button", async () => {
  const { slot, calls } = await render({ todos: threeDays() });
  await slot.findByText("ревью PR");
  const back = slot.getByRole("button", { name: "Предыдущий день" });

  // Two clicks before the first answer still mean two days.
  fireEvent.click(back);
  fireEvent.click(back);

  await slot.findByText("В этот день записей нет.");
  expect(calls("todos_list").at(-1)?.input).toEqual({ day: "2026-12-12" });
  expect(day(slot)).toBe("сб, 12 дек.");
  slot.getByText("Что было сделано");

  fireEvent.click(slot.getByRole("button", { name: "Сегодня" }));

  await slot.findByText("ревью PR");
  expect(day(slot)).toBe("Сегодня");
});

it("writes to the day being shown: a todo added and ticked on yesterday stays there", async () => {
  const { slot, calls } = await render({ todos: threeDays() });
  await slot.findByText("ревью PR");
  fireEvent.click(slot.getByRole("button", { name: "Предыдущий день" }));
  await slot.findByText("созвон с командой");

  fireEvent.change(slot.getByLabelText("Новая задача"), { target: { value: "деплой на dev" } });
  fireEvent.click(slot.getByRole("button", { name: "Добавить" }));
  await slot.findByText("деплой на dev");
  expect(calls("todos_add")[0]?.input).toEqual({ title: "деплой на dev", day: YESTERDAY });

  fireEvent.click(slot.getByLabelText("Отметить сделанной: деплой на dev"));
  await slot.findByLabelText("Вернуть в работу: деплой на dev");
  expect(calls("todos_set_done")[0]?.input).toEqual({ id: "t4", done: true, day: YESTERDAY });
  await slot.findByText("2 из 3 сделано");

  fireEvent.click(slot.getByRole("button", { name: "Следующий день" }));
  await slot.findByText("ревью PR");
  expect(slot.queryByText("деплой на dev")).toBeNull();
});

it("shows a todo finished today as still open on yesterday, with the day it was finished", async () => {
  const { slot } = await render({
    todos: [todo("t1", "долгая задача", { day: YESTERDAY, done: true, doneDay: TODAY })],
  });
  await slot.findByLabelText("Вернуть в работу: долгая задача");

  fireEvent.click(slot.getByRole("button", { name: "Предыдущий день" }));

  await slot.findByLabelText("Отметить сделанной: долгая задача");
  slot.getByText("сделана 14 дек.");
  slot.getByText("0 из 1 сделано");
});

it("ticks a todo at once, before the server answers, and keeps the tick when an older read lands", async () => {
  let openGate = () => {};
  const { slot, state, calls } = await render({
    todos: [todo("t1", "ревью PR")],
    setDone: () => new Promise<Todo>(() => undefined),
  });
  await slot.findByText("0 из 1 сделано");

  // A read starts before the tick and answers after it, still with the todo open.
  state.listGate = new Promise<void>((resolve) => (openGate = resolve));
  await slot.behavior.emitRealtime("todos-changed", null);
  fireEvent.click(slot.getByLabelText("Отметить сделанной: ревью PR"));
  await slot.findByText("1 из 1 сделано");
  expect(calls("todos_set_done")[0]?.input).toEqual({ id: "t1", done: true, day: null });

  await act(async () => {
    openGate();
    await state.listGate;
  });

  slot.getByText("1 из 1 сделано");
  slot.getByLabelText("Вернуть в работу: ревью PR");
});

it("lists pull requests as links with their state, and refreshes on demand", async () => {
  const { slot, calls } = await render({ prs: { prs: [pullRequest], total: 1, fetchedAt: Date.now(), error: null } });

  const link = (await slot.findByText("Fix the login form")).closest("a");
  expect(link?.getAttribute("href")).toBe(pullRequest.url);
  slot.getByText(/^mono #41 → main · /);
  slot.getByRole("img", { name: "Черновик" });
  fireEvent.click(slot.getByRole("button", { name: "Статусы mono #41 · CI упал" }));
  expect(slot.getByRole("link", { name: "Нужны правки: mono #41" }).getAttribute("href")).toBe(pullRequest.url);
  slot.getByText(/^1 открыто · обновлено в /);
  expect(calls("prs_list")[0]?.input).toEqual({ refresh: false });

  fireEvent.click(within(slot.getByRole("region", { name: "Мои PR" })).getByRole("button", { name: "Обновить" }));
  await waitFor(() => expect(calls("prs_list").at(-1)?.input).toEqual({ refresh: true }));
});

it("says when the search has more pull requests than it shows", async () => {
  const { slot } = await render({ prs: { prs: [pullRequest], total: 73, fetchedAt: Date.now(), error: null } });

  await slot.findByText(/^Показано 1 из 73 · /);
});

it("shows why pull requests could not be read", async () => {
  const { slot } = await render({ prs: { prs: [], total: 0, fetchedAt: null, error: "gh: not logged in" } });

  await slot.findByText(/gh: not logged in/);
  expect(slot.queryByText("Открытых PR нет.")).toBeNull();
});

const docsPullRequest: PullRequest = {
  ...pullRequest,
  repo: "acme/docs",
  number: 7,
  title: "Update the guide",
  url: "https://github.com/acme/docs/pull/7",
};
const twoRepos = { prs: [pullRequest, docsPullRequest], total: 2, fetchedAt: Date.now(), error: null };

async function openRepoFilter(slot: Awaited<ReturnType<typeof render>>["slot"]) {
  const trigger = await slot.findByRole("button", { name: /Репозитории/ });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.click(trigger);
  return slot.findAllByRole("menuitemcheckbox");
}

it("hides a repository's pull requests from the dropdown, and keeps the menu open", async () => {
  const { slot, calls } = await render({ prs: twoRepos });
  await slot.findByText("Update the guide");

  const items = await openRepoFilter(slot);
  expect(items.map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([
    ["docs1", "true"],
    ["mono1", "true"],
  ]);

  fireEvent.click(items[0]!);

  await waitFor(() => expect(slot.queryByText("Update the guide")).toBeNull());
  slot.getByText("Fix the login form");
  slot.getByText(/^1 открыто · 1 скрыто · обновлено в /);
  // The open menu hides the rest of the page from role queries.
  slot.getByText("· скрыто 1");
  expect(calls("prs_set_repo_hidden").map((call) => call.input)).toEqual([{ repo: "acme/docs", hidden: true }]);
  // Still open, with the row now unchecked.
  expect(slot.getAllByRole("menuitemcheckbox")[0]?.getAttribute("aria-checked")).toBe("false");

  // The saved filter is what the next read brings back.
  await waitFor(() => expect(calls("prs_list")).toHaveLength(2));
  expect(slot.queryByText("Update the guide")).toBeNull();
});

it("keeps both toggles when the first write answers after the second click", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const { slot, calls } = await render({
    prs: twoRepos,
    beforeSetRepoHidden: (repo) => (repo === "acme/docs" ? held : Promise.resolve()),
  });
  await slot.findByText("Update the guide");
  const items = await openRepoFilter(slot);

  fireEvent.click(items[0]!);
  fireEvent.click(items[1]!);
  await slot.findByText("Все открытые PR — в скрытых репозиториях.");

  // The second write landed and announced itself; the first is still on its way.
  await waitFor(() => expect(calls("prs_set_repo_hidden")).toHaveLength(2));
  await slot.behavior.emitRealtime("prs-changed", null);
  expect(calls("prs_list")).toHaveLength(1);
  slot.getByText("Все открытые PR — в скрытых репозиториях.");

  await act(async () => {
    release();
    await held;
  });

  await waitFor(() => expect(calls("prs_list")).toHaveLength(2));
  slot.getByText("Все открытые PR — в скрытых репозиториях.");
  expect(slot.getAllByRole("menuitemcheckbox").map((item) => item.getAttribute("aria-checked"))).toEqual([
    "false",
    "false",
  ]);
});

it("names the owner when two repositories share a name", async () => {
  const other = { ...docsPullRequest, repo: "other/docs", url: "https://github.com/other/docs/pull/7" };
  const { slot } = await render({ prs: { ...twoRepos, prs: [pullRequest, other, docsPullRequest], total: 3 } });
  await slot.findByText("Fix the login form");

  const items = await openRepoFilter(slot);

  expect(items.map((item) => item.textContent)).toEqual(["acme/docs1", "other/docs1", "mono1"]);
});

it("does not claim every open pull request is hidden when the search has more than it read", async () => {
  const { slot } = await render({ prs: { ...twoRepos, total: 73, hiddenRepos: ["acme/docs", "acme/mono"] } });

  await slot.findByText("Все 2 прочитанных PR из 73 — в скрытых репозиториях.");
});

it("shows a hidden repository again from the dropdown, also when it has no open pull requests", async () => {
  const { slot, calls } = await render({ prs: { ...twoRepos, hiddenRepos: ["acme/docs", "acme/infra"] } });
  await slot.findByText("Fix the login form");
  expect(slot.queryByText("Update the guide")).toBeNull();

  const items = await openRepoFilter(slot);
  expect(items.map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([
    ["docs1", "false"],
    ["infra0", "false"],
    ["mono1", "true"],
  ]);

  fireEvent.click(items[0]!);

  await slot.findByText("Update the guide");
  slot.getByText(/^2 открыто · обновлено в /);
  expect(calls("prs_set_repo_hidden").map((call) => call.input)).toEqual([{ repo: "acme/docs", hidden: false }]);
});

it("says so when every open pull request is in a hidden repository", async () => {
  const { slot } = await render({ prs: { ...twoRepos, hiddenRepos: ["acme/docs", "acme/mono"] } });

  await slot.findByText("Все открытые PR — в скрытых репозиториях.");
  slot.getByText(/^0 открыто · 2 скрыто · /);
  expect(slot.queryByText("Открытых PR нет.")).toBeNull();
});

it("puts the repository back when hiding it could not be saved", async () => {
  const { slot } = await render({
    prs: twoRepos,
    beforeSetRepoHidden: () => Promise.reject(new Error("storage is read-only")),
  });
  await slot.findByText("Update the guide");

  fireEvent.click((await openRepoFilter(slot))[0]!);

  await slot.findByText("Не удалось сохранить фильтр: storage is read-only");
  await slot.findByText("Update the guide");
  expect(slot.queryByText(/Не удалось прочитать PR/)).toBeNull();
  expect(slot.getAllByRole("menuitemcheckbox")[0]?.getAttribute("aria-checked")).toBe("true");
});

it("follows a filter changed in another window", async () => {
  const { slot, state } = await render({ prs: twoRepos });
  await slot.findByText("Update the guide");

  state.prs = { ...state.prs, hiddenRepos: ["acme/docs"] };
  await slot.behavior.emitRealtime("prs-changed", null);

  await waitFor(() => expect(slot.queryByText("Update the guide")).toBeNull());
});

it("reads everything again when the page becomes visible, for a day that changed meanwhile", async () => {
  const { slot, state, calls } = await render({ todos: [todo("t1", "вчерашняя", { done: true, doneDay: TODAY })] });
  await slot.findByText("вчерашняя");
  const reads = calls("todos_list").length;

  state.todos = [];
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await waitFor(() => expect(slot.queryByText("вчерашняя")).toBeNull());
  expect(calls("todos_list").length).toBeGreaterThan(reads);
});

const healthy: PullRequest = { ...docsPullRequest, checks: "passing", review: "review-required" };
const oneBroken = { prs: [pullRequest, healthy], total: 2, fetchedAt: Date.now(), error: null };
const navigations = (slot: Awaited<ReturnType<typeof render>>["slot"]) => JSON.stringify(slot.inspection.navigateCalls);

it("offers a repair only for a broken pull request, starts it and leads to its thread", async () => {
  const { slot, calls } = await render({ prs: oneBroken });

  fireEvent.click(await slot.findByRole("button", { name: /^Статусы mono #41/ }));
  const button = await slot.findByRole("button", { name: "Починить CI: mono #41, в проекте «Acme web»" });
  expect(slot.getAllByRole("button", { name: /^Починить/ })).toHaveLength(1);
  // The project is named before the click, and the button is not part of the link to GitHub.
  expect(button.parentElement?.getAttribute("title")).toBe("CI упал. Тред починки откроется в проекте «Acme web»");
  expect(button.closest("a")).toBeNull();

  fireEvent.click(button);
  const working = await slot.findByRole("button", { name: "Чинится: mono #41" });
  await waitFor(() => expect((working as HTMLButtonElement).disabled).toBe(false));
  expect(calls("prs_fix").map((call) => call.input)).toEqual([{ url: pullRequest.url }]);
  expect(slot.queryByRole("button", { name: /^Починить/ })).toBeNull();
  expect(navigations(slot)).not.toContain("thr_fix");

  fireEvent.click(slot.getByRole("button", { name: "Чинится: mono #41" }));
  expect(navigations(slot)).toContain("thr_fix");
});

it("does not lead to the thread before while a new repair is starting", async () => {
  let answer = (_: { fix: PrFix }) => {};
  const { slot } = await render({
    prs: { ...oneBroken, fixes: [{ url: pullRequest.url, threadId: "thr_before", state: "finished" }] },
    startFix: () => new Promise((resolve) => (answer = resolve)),
  });

  fireEvent.click(await slot.findByRole("button", { name: /^Статусы mono #41/ }));
  fireEvent.click(await slot.findByRole("button", { name: /^Починить CI: mono #41/ }));

  const working = await slot.findByRole("button", { name: "Чинится: mono #41" });
  expect((working as HTMLButtonElement).disabled).toBe(true);
  await act(async () => answer({ fix: { url: pullRequest.url, threadId: "thr_fix", state: "working" } }));
});

it("leads from a healthy status to GitHub, and from a broken one to its repair", async () => {
  const { slot, calls } = await render({
    prs: { ...oneBroken, prs: [{ ...pullRequest, checks: "passing", conflicts: true }, { ...healthy, checks: "pending" }] },
  });

  fireEvent.click(await slot.findByRole("button", { name: /^Статусы mono #41/ }));
  const conflict = await slot.findByRole("button", { name: "Починить конфликт: mono #41, в проекте «Acme web»" });
  expect(conflict.parentElement?.getAttribute("title")).toMatch(/^Конфликт с main\. /);
  fireEvent.click(slot.getByRole("button", { name: /^Статусы docs #7/ }));
  const href = (name: string) => slot.getByRole("link", { name }).getAttribute("href");
  expect(href("CI прошёл: mono #41")).toBe(`${pullRequest.url}/checks`);
  expect(href("CI идёт: docs #7")).toBe(`${healthy.url}/checks`);
  expect(href("Ждёт ревью: docs #7")).toBe(healthy.url);

  fireEvent.click(conflict);
  await slot.findByRole("button", { name: "Чинится: mono #41" });
  expect(calls("prs_fix").map((call) => call.input)).toEqual([{ url: pullRequest.url }]);
  // Still broken, so the icon stays, but it starts nothing while the repair is under way.
  expect(href("Конфликт с main: mono #41")).toBe(pullRequest.url);
});

it("shows the conflict first and offers both repairs after opening when the checks fail and there is a conflict", async () => {
  const { slot } = await render({ prs: { ...oneBroken, prs: [{ ...pullRequest, conflicts: true }] } });

  const summary = await slot.findByRole("button", { name: "Статусы mono #41 · Конфликт с main" });
  expect(summary.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(summary);
  await slot.findByRole("button", { name: /^Починить CI: mono #41/ });
  slot.getByRole("button", { name: /^Починить конфликт: mono #41/ });
});

it("starts one repair for a double click", async () => {
  let answer = (_: { fix: PrFix }) => {};
  const { slot, calls } = await render({
    prs: oneBroken,
    startFix: () => new Promise((resolve) => (answer = resolve)),
  });

  fireEvent.click(await slot.findByRole("button", { name: /^Статусы mono #41/ }));
  const button = await slot.findByRole("button", { name: "Починить CI: mono #41, в проекте «Acme web»" });
  fireEvent.click(button);
  fireEvent.click(button);

  const working = await slot.findByRole("button", { name: "Чинится: mono #41" });
  expect((working as HTMLButtonElement).disabled).toBe(true);
  expect(calls("prs_fix")).toHaveLength(1);
  await act(async () => answer({ fix: { url: pullRequest.url, threadId: "thr_fix", state: "working" } }));
});

it("says why a repair did not start and offers it again", async () => {
  const { slot } = await render({
    prs: oneBroken,
    startFix: () => Promise.reject(new Error("Для acme/mono нет проекта bb.")),
  });

  fireEvent.click(await slot.findByRole("button", { name: /^Статусы mono #41/ }));
  fireEvent.click(await slot.findByRole("button", { name: "Починить CI: mono #41, в проекте «Acme web»" }));

  await slot.findByText("Не удалось начать починку: Для acme/mono нет проекта bb.");
  slot.getByRole("button", { name: "Починить CI: mono #41, в проекте «Acme web»" });

  fireEvent.click(within(slot.getByRole("region", { name: "Мои PR" })).getByRole("button", { name: "Обновить" }));
  await waitFor(() => expect(slot.queryByText(/Не удалось начать починку/)).toBeNull());
});

it("leads to a repair that waits for an answer", async () => {
  const { slot } = await render({
    prs: { ...oneBroken, fixes: [{ url: pullRequest.url, threadId: "thr_9", state: "waiting" }] },
  });

  fireEvent.click(await slot.findByRole("button", { name: "Ждёт ответа: mono #41" }));

  expect(navigations(slot)).toContain("thr_9");
  expect(slot.queryByRole("button", { name: /^Починить/ })).toBeNull();
});

it("keeps the way to an ended repair, and offers another one while the pull request is broken", async () => {
  const { slot } = await render({
    prs: {
      ...oneBroken,
      fixes: [
        { url: pullRequest.url, threadId: "thr_9", state: "failed" },
        { url: healthy.url, threadId: "thr_8", state: "finished" },
      ],
    },
  });

  fireEvent.click(await slot.findByRole("button", { name: /^Статусы mono #41/ }));
  await slot.findByRole("button", { name: "Тред починки, остановился с ошибкой: mono #41" });
  slot.getByRole("button", { name: "Починить CI: mono #41, в проекте «Acme web»" });
  slot.getByRole("button", { name: "Тред починки: docs #7" });
  expect(slot.queryByRole("button", { name: /^Починить .*: docs #7/ })).toBeNull();
});

it("re-reads the list on a timer while a repair is under way", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { slot, state, calls } = await render({
    prs: { ...oneBroken, fixes: [{ url: pullRequest.url, threadId: "thr_9", state: "waiting" }] },
  });
  await slot.findByRole("button", { name: "Ждёт ответа: mono #41" });

  state.prs = { ...state.prs, fixes: [{ url: pullRequest.url, threadId: "thr_9", state: "finished" }] };
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  await slot.findByRole("button", { name: "Тред починки: mono #41" });

  const reads = calls("prs_list").length;
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(calls("prs_list")).toHaveLength(reads);
});
