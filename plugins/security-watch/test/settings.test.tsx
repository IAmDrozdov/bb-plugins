// @vitest-environment jsdom
// The settings section on the real server half: bb and the engine are stand-ins.
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { rpcContract } from "../contract";
import { folders, start } from "./helpers";

const open: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  cleanup();
  for (const close of open.splice(0)) await close();
});

async function render(configured = true) {
  const { state, repo } = folders(configured ? "clean" : null, 3);
  const { call, harness } = await start(configured ? state : "", configured ? repo : "", { describe: { serverCapable: [repo], fixable: [repo] } });
  open.push(() => harness.lifecycle.dispose());
  const app = await loadPluginApp(() => import("../app"));
  const rpc = Object.fromEntries(Object.keys(rpcContract).map((method) => [method, (input: unknown) => call(method, input)]));
  return { slot: renderSlot(app.settingsSections[0]!, {}, { rpc }), config: () => JSON.parse(readFileSync(join(state, "config.json"), "utf8")) };
}

it("edits the folders and the fix mode, and asks before the dangerous steps", async () => {
  const { slot, config } = await render();
  fireEvent.click(await slot.findByRole("radio", { name: /Выкатывать сразу/ }));
  fireEvent.click(within(await slot.findByRole("dialog")).getByRole("button", { name: "Отмена" }));
  expect(config().fixMode).toBe("ask");
  fireEvent.click(slot.getByRole("radio", { name: /Только сообщать/ }));
  await waitFor(() => expect(config().fixMode).toBe("off"));
  slot.getByText("Исправляет движок только acme/shop. По остальным папкам он сообщает.");

  const checks = slot.getByRole("button", { name: "Проверки «acme/shop»" });
  expect(checks.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(checks);
  fireEvent.click(slot.getByRole("button", { name: "Убрать «acme/shop» из списка" }));
  const dialog = within(await slot.findByRole("dialog"));
  dialog.getByText(/прекратятся проверки живого сервера и исправления/);
  fireEvent.click(dialog.getByRole("button", { name: "Отмена" }));
  expect(config().targets[0].id).toBe("shop");

  fireEvent.click(slot.getByRole("switch", { name: "Проверять «acme/shop»" }));
  await waitFor(() => expect(config().targets[0].enabled).toBe(false));

  fireEvent.change(slot.getByRole("textbox", { name: "Путь к папке" }), { target: { value: "/nope/nothing" } });
  fireEvent.click(slot.getByRole("button", { name: "Добавить" }));
  await slot.findByText("Такой папки нет.");
});

it("says what to fill in, and offers nothing else, until it is set up", async () => {
  const { slot } = await render(false);
  await slot.findByText(/Плагин ещё не настроен. Заполни выше «Репозиторий движка» и «Папка записей»/);
  expect(slot.queryByRole("button")).toBeNull();
});
