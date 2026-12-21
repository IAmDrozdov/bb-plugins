// @vitest-environment jsdom
// The «Диск» card when things go wrong: no scan, a failed or stale scan, a refused cleanup, a scan that changes mid-choice.
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, expect, it } from "vitest";
import type { DiskItem, DiskScan } from "./disk-model";
import type { DiskView } from "./server";

const GIB = 1024 ** 3;
const HEAD = "a".repeat(40);

function entry(id: string, title: string, group: DiskItem["group"], category: DiskItem["category"], reasons: string[], bytes = GIB): DiskItem {
  const action: DiskItem["action"] =
    group === "keep" || group === "protected"
      ? null
      : category === "worktree"
        ? { kind: "worktree", repo: "/Users/u/work/proj", path: `/Users/u/work/agents/worktrees/${id}`, head: HEAD }
        : category === "docker"
          ? { kind: "containers", names: [id], volumes: [] }
          : { kind: "cache", id: "uv" };
  return { id, category, area: category, title, detail: "", bytes, group, reasons, fingerprint: id, action };
}
const ITEMS: DiskItem[] = [
  entry("wt-a", "proj · feature-a", "safe", "worktree", ["PR #12 смёрджен, HEAD совпадает", "7 дней без дела"], 2 * GIB),
  entry("wt-b", "proj · feature-b", "keep", "worktree", ["Есть незакоммиченные изменения: 3"]),
  entry("uv", "Кэш uv", "safe", "cache", ["Скачается заново при надобности"], 70 * GIB),
  entry("shared_db", "shared_db", "ask", "docker", ["Чей контейнер, неизвестно"]),
  entry("claude", "Транскрипты Claude Code", "protected", "protected", ["Сессии и телеметрия не удаляются"], 5 * GIB),
];

function scan(overrides: Partial<DiskScan> = {}): DiskScan {
  return {
    scannedAt: Date.now(),
    disk: { total: 900 * GIB, used: 600 * GIB, free: 300 * GIB },
    items: ITEMS,
    areas: [
      { id: "worktree", title: "Ворктри · proj", category: "worktree", safe: 2 * GIB, ask: 0, keep: GIB, protected: 0 },
      { id: "cache", title: "Кэши", category: "cache", safe: 70 * GIB, ask: 0, keep: 0, protected: 0 },
    ],
    warnings: [],
    ...overrides,
  };
}
function view(overrides: Partial<DiskView> = {}): DiskView {
  return { scan: scan(), busy: null, error: null, lastClean: null, archive: null, archiveFolder: "", history: [], ...overrides };
}

async function render(initial: { view?: DiskView; viewFails?: boolean; clean?: (ids: string[]) => Promise<{ started: true }> } = {}) {
  const state = { view: initial.view ?? view() };
  // The disk is a tab of «Система»; it opens on that tab, and the live process tabs stay unread.
  localStorage.setItem("today.tab.system", "Диск");
  const app = await loadPluginApp(() => import("./app"));
  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    {
      rpc: {
        disk_view: () => {
          if (initial.viewFails) throw new Error("host offline");
          return state.view;
        },
        disk_refresh: () => {
          state.view = { ...state.view, busy: { kind: "scan", startedAt: Date.now(), count: 0 } };
          return { started: true };
        },
        disk_clean: ({ ids }: { ids: string[] }) => (initial.clean ? initial.clean(ids) : { started: true }),
      },
    } as never,
  );
  const card = await slot.findByRole("tabpanel", { name: "Диск" });
  const calls = (method: string) => slot.inspection.rpcCalls.filter((call) => call.method === method);
  const box = (title: string) => within(card).queryByRole("checkbox", { name: `Удалить «${title}»` });
  const checked = (title: string) => box(title)?.getAttribute("aria-checked");
  const button = (name: string | RegExp) => within(card).getByRole("button", { name }) as HTMLButtonElement;
  const changed = async (next: DiskView) => {
    state.view = next;
    await act(async () => slot.behavior.emitRealtime("disk-changed", null));
  };
  return { slot, card, state, calls, box, checked, button, changed };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("before the first scan offers only a scan, and says it deletes nothing", async () => {
  const { card, calls, button } = await render({ view: view({ scan: null }) });
  await within(card).findByText(/Скан займёт несколько минут и ничего не удаляет/);
  expect(button("Почистить…").disabled).toBe(true);

  fireEvent.click(button("Обновить"));
  await waitFor(() => expect(calls("disk_refresh")).toHaveLength(1));
  await within(card).findByText(/Первый скан/);
  expect(button("Обновить").disabled).toBe(true);
});

it("shows why the card could not load", async () => {
  const { card } = await render({ viewFails: true });
  await within(card).findByText(/Не удалось прочитать данные диска: host offline/);
  expect((within(card).getByRole("button", { name: "Почистить…" }) as HTMLButtonElement).disabled).toBe(true);
});

it("shows a failed scan next to the last good one, and what the scan could not read", async () => {
  const { card } = await render({ view: view({ error: "Машина недоступна", scan: scan({ warnings: ["gh не ответил: PR не проверены, ворктри ушли в «спросить»"] }) }) });
  await within(card).findByText("Скан не удался: Машина недоступна");
  within(card).getByRole("list", { name: "Что скан не смог прочитать" });
  within(card).getByText(/gh не ответил/);
  within(card).getByLabelText("Кто что занимает");
});

it("lists each tab's items with their reasons", async () => {
  const { slot, card } = await render();
  fireEvent.click(within(card).getByRole("tab", { name: "Ворктри" }));
  within(card).getByText("proj · feature-a");
  within(card).getByText("PR #12 смёрджен, HEAD совпадает · 7 дней без дела");
  within(card).getByText("Есть незакоммиченные изменения: 3");
  expect(within(card).queryByText("Кэш uv")).toBeNull();

  fireEvent.click(within(card).getByRole("tab", { name: "Docker" }));
  within(card).getByText("Чей контейнер, неизвестно");
  expect(slot.queryByText("proj · feature-a")).toBeNull();
});

it("checks the safe items, leaves the rest to the owner, and offers no box for what is kept or protected", async () => {
  const { card, checked, box, button } = await render();
  fireEvent.click(button("Почистить…"));
  expect(checked("proj · feature-a")).toBe("true");
  expect(checked("Кэш uv")).toBe("true");
  expect(checked("shared_db")).toBe("false");
  expect(box("proj · feature-b")).toBeNull();
  expect(box("Транскрипты Claude Code")).toBeNull();
  within(card).getByText(/Защищено и не трогаем: 2 объекта/);
});

it("deletes only after a second click, and sends exactly the chosen items", async () => {
  const { card, calls, box, button, state } = await render();
  fireEvent.click(button("Почистить…"));
  fireEvent.click(box("Кэш uv")!);
  fireEvent.click(box("shared_db")!);

  fireEvent.click(button("Удалить выбранное"));
  within(card).getByText(/Удалить 2 объекта .* машина проверит каждый заново/);
  expect(box("shared_db")!.hasAttribute("disabled")).toBe(true);
  fireEvent.click(button("Отмена"));
  expect(calls("disk_clean")).toHaveLength(0);

  fireEvent.click(button("Удалить выбранное"));
  fireEvent.click(button("Да, удалить"));
  await waitFor(() => expect(calls("disk_clean")).toHaveLength(1));
  expect(calls("disk_clean")[0]?.input).toEqual({ ids: ["wt-a", "shared_db"], scannedAt: state.view.scan!.scannedAt });
  await waitFor(() => expect(within(card).queryByLabelText("Очистка")).toBeNull());
});

it("cannot delete when nothing is chosen", async () => {
  const { box, button } = await render();
  fireEvent.click(button("Почистить…"));
  fireEvent.click(box("proj · feature-a")!);
  fireEvent.click(box("Кэш uv")!);
  expect(button("Удалить выбранное").disabled).toBe(true);
});

it("takes at most 500 items at once", async () => {
  const many = Array.from({ length: 501 }, (_, n) => entry(`c${n}`, `Кэш ${n}`, "safe", "cache", ["пакеты"], 1));
  const { card, button } = await render({ view: view({ scan: scan({ items: many }) }) });
  fireEvent.click(button("Почистить…"));
  within(card).getByText(/не больше 500 объектов/);
  expect(button("Удалить выбранное").disabled).toBe(true);
});

it("will not delete from a scan older than an hour", async () => {
  const { card, button } = await render({ view: view({ scan: scan({ scannedAt: Date.now() - 61 * 60_000 }) }) });
  fireEvent.click(button("Почистить…"));
  within(card).getByText(/Скан старше часа/);
  expect(button("Удалить выбранное").disabled).toBe(true);
});

it("says why the server refused, and lets the owner try again", async () => {
  const { card, calls, button } = await render({ clean: () => Promise.reject(new Error("Скан старше часа: обновите его перед очисткой.")) });
  fireEvent.click(button("Почистить…"));
  fireEvent.click(button("Удалить выбранное"));
  fireEvent.click(button("Да, удалить"));
  await within(card).findByText("Очистка не началась: Скан старше часа: обновите его перед очисткой.");
  within(card).getByLabelText("Очистка");
  expect(button("Удалить выбранное").disabled).toBe(false);
  expect(calls("disk_clean")).toHaveLength(1);
});

it("locks both buttons and hides the choice while a cleanup runs", async () => {
  const { card, button, changed } = await render();
  fireEvent.click(button("Почистить…"));
  await changed(view({ busy: { kind: "clean", startedAt: Date.now(), count: 2 } }));
  await within(card).findByText("Чищу: 2 объекта…");
  expect(button("Обновить").disabled).toBe(true);
  expect(button("Почистить…").disabled).toBe(true);
  expect(within(card).queryByLabelText("Очистка")).toBeNull();
});

it("reports what the last cleanup refused or failed, with the reason", async () => {
  const { card } = await render({
    view: view({
      lastClean: {
        at: Date.now(),
        results: [
          { id: "wt:a", title: "proj · feature-a", outcome: "removed", message: "Удалено", bytes: 2 * GIB },
          { id: "wt-c", title: "proj · feature-c", outcome: "refused", message: "Появились незакоммиченные изменения", bytes: 0 },
          { id: "uv", title: "Кэш uv", outcome: "failed", message: "Машина не ответила, результат неизвестен (timeout)", bytes: 0 },
        ],
      },
    }),
  });
  const last = await within(card).findByLabelText("Последняя очистка");
  within(last).getByText(/удалено 1 объект \(до 2 ГБ\), не удалено 2 объекта/);
  within(last).getByText("Не тронуто");
  within(last).getByText("Ошибка");
  const list = within(last).getByRole("button", { name: "Что удалено: 1 объект" });
  expect(list.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(list);
  expect(list.getAttribute("aria-expanded")).toBe("true");
  within(within(last).getByRole("region", { name: "Удалено: Ворктри" })).getByText("proj · feature-a");
  within(last).getByText(/proj · feature-c: Появились незакоммиченные изменения/);
  within(last).getByText(/Кэш uv: Машина не ответила, результат неизвестен/);
});

it("keeps the choice when the same scan is read again, and starts over on a new scan", async () => {
  const { card, checked, box, button, changed, state } = await render();
  fireEvent.click(button("Почистить…"));
  fireEvent.click(box("proj · feature-a")!);
  await changed({ ...state.view });
  expect(checked("proj · feature-a")).toBe("false");

  fireEvent.click(button("Удалить выбранное"));
  await changed(view({ scan: scan({ scannedAt: Date.now() + 1000 }) }));
  // The list changed under the question: it is asked again from the new scan.
  expect(within(card).queryByRole("button", { name: "Да, удалить" })).toBeNull();
  expect(checked("proj · feature-a")).toBe("true");
});
