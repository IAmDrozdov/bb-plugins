// @vitest-environment jsdom
// «Оптимизировать» on the page: presets, a choice by hand, the way back, and the card about the game.
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, expect, it } from "vitest";
import { hintFor } from "./optimize-hint";
import type { OptimizeItem, OptimizeView } from "./optimize-model";

const GIB = 1024 ** 3;
const item = (id: string, kind: OptimizeItem["kind"], title: string, over: Partial<OptimizeItem> = {}): OptimizeItem => ({ id, kind, title, depth: 0, working: true, stands: [], owner: null, can: ["keep", "soft", "stop"], presets: { work: "soft", game: "stop" }, cpu: 100, mem: GIB, gpu: 0, ...over });
const ready: OptimizeView = {
  available: true,
  game: "Acme Quest",
  limit: "gpu",
  machine: { cores: 10, cpu: 5, gpu: 91, memUsed: 8 * GIB, memTotal: 16 * GIB, pressure: "normal" },
  load: { cpu: 4, mem: 4 * GIB, gpu: 40 },
  on: null,
  busy: null,
  problems: [],
  items: [
    item("window", "window", "Анимация в окне bb", { can: ["keep", "soft"], presets: { work: "soft", game: "soft" }, gpu: 10 }),
    item("thread:a", "thread", "Cart", { stands: [{ name: "task101", containers: 4 }] }),
    item("app:chat", "app", "Chat", { can: ["keep", "stop"], presets: { work: "keep", game: "keep" } }),
  ],
};
const on: OptimizeView = { ...ready, items: [], on: { since: 1, before: { cpu: 4, mem: 4 * GIB, gpu: 50 }, rows: [{ id: "thread:a", kind: "thread", mode: "soft", title: "Cart", held: false, error: null }, { id: "stand:task101", kind: "stand", mode: "stop", title: "task101", held: false, error: "Не запустились: task101-pg" }] } };

async function render(view: () => OptimizeView, open = true) {
  const calls: [string, unknown][] = [];
  const app = await loadPluginApp(() => import("./app"));
  const answer = (name: string) => (input: unknown) => {
    calls.push([name, input]);
    return { started: true };
  };
  const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, {
    rpc: {
      system_view: () => ({ samples: [], cpu: [], memUsed: [], at: null, memAt: null, machine: null, nodes: [], error: null, footprintMs: 15_000, background: true }),
      optimize_state: () => ({ available: view().available, game: null, on: null, busy: false }),
      optimize_view: view,
      optimize_apply: answer("apply"),
      optimize_undo: answer("undo"),
    },
  } as never);
  const card = within(await slot.findByRole("region", { name: "Система" }));
  if (open) fireEvent.click(await card.findByRole("button", { name: "Оптимизировать" }));
  return { slot, card, calls };
}
afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("shows what is at its limit, forecasts a preset and sends the choice", async () => {
  const { card, calls } = await render(() => ready);
  await card.findByText("Упёрлась видеокарта: занята на 91 %");
  expect(card.getByText("Работает · стенд task101: 4 контейнера")).toBeTruthy();
  expect(card.getByText("до −25 %")).toBeTruthy();
  fireEvent.click(card.getByRole("tab", { name: "Только игра" }));
  expect(within(card.getByRole("radiogroup", { name: "Cart" })).getByRole("radio", { name: "Стоп" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(within(card.getByRole("radiogroup", { name: "Chat" })).getByRole("radio", { name: "Закрыть" }));
  fireEvent.click(card.getByRole("button", { name: "Оптимизировать · 3" }));
  await waitFor(() => expect(calls).toEqual([["apply", { choices: [{ id: "window", mode: "soft", working: true, byHand: false }, { id: "thread:a", mode: "stop", working: true, byHand: false }, { id: "app:chat", mode: "stop", working: true, byHand: true }], preset: null }]]));
});

it("a finished thread is unloaded, a working one stopped", async () => {
  const { card } = await render(() => ({ ...ready, items: [item("thread:b", "thread", "Search", { working: false, can: ["keep", "stop"], presets: { work: "stop", game: "stop" } })] }));
  const choice = within(await card.findByRole("radiogroup", { name: "Search" }));
  expect(choice.getAllByRole("radio").map((radio) => [radio.textContent, radio.getAttribute("aria-checked")])).toEqual([["Как есть", "false"], ["Выгрузить", "true"]]);
});

it("nothing chosen, nothing to press", async () => {
  const { card } = await render(() => ready);
  fireEvent.click(await card.findByRole("tab", { name: "Ничего" }));
  expect((card.getByRole("button", { name: "Оптимизировать · 0" }) as HTMLButtonElement).disabled).toBe(true);
});

it("one thing goes back alone, ⌘Z lets it go again, and the next ⌘Z brings everything back", async () => {
  const { card, calls } = await render(() => on);
  fireEvent.click(await card.findByRole("button", { name: "Вернуть: Cart" }));
  await waitFor(() => expect((card.getByRole("button", { name: /Вернуть всё/ }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.keyDown(window, { code: "KeyZ", metaKey: true });
  await waitFor(() => expect(calls).toHaveLength(2));
  await waitFor(() => expect((card.getByRole("button", { name: /Вернуть всё/ }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.keyDown(window, { code: "KeyZ", metaKey: true });
  await waitFor(() => expect(calls).toEqual([["undo", { ids: ["thread:a"] }], ["apply", { choices: [{ id: "thread:a", mode: "soft", working: false }], preset: null }], ["undo", { ids: null }]]));
  expect(card.getByText("Не запустились: task101-pg")).toBeTruthy();
});

it("⌘Z in a text field stays with the text", async () => {
  const { slot, card, calls } = await render(() => on);
  await card.findByRole("button", { name: "Вернуть: Cart" });
  fireEvent.keyDown(slot.container.querySelector("input")!, { code: "KeyZ", metaKey: true });
  await Promise.resolve();
  expect(calls).toEqual([]);
});

it("has no button without the running-now plugin", async () => {
  const { card, slot } = await render(() => ({ ...ready, available: false }), false);
  await waitFor(() => expect(slot.inspection.rpcCalls.some((call) => call.method === "optimize_state")).toBe(true));
  expect(card.queryByRole("button", { name: "Оптимизировать" })).toBeNull();
});

it("the card asks once per launch, and after the game only when it is really gone", () => {
  const state = { available: true, game: { key: "9@x", name: "Acme Quest" }, on: null, busy: false };
  expect(hintFor(state, 0, "")).toEqual({ kind: "start", key: "start:9@x", game: "Acme Quest" });
  expect(hintFor(state, 0, "start:9@x")).toBeNull();
  const over = { ...state, game: null, on: { since: 5, game: "Acme Quest" } };
  expect([hintFor(over, 1, ""), hintFor(over, 2, "")?.kind, hintFor(over, 2, "end:5")]).toEqual([null, "end", null]);
  expect(hintFor({ ...over, on: { since: 5, game: null } }, 9, "")).toBeNull();
  expect(hintFor({ ...state, available: false }, 0, "")).toBeNull();
});
