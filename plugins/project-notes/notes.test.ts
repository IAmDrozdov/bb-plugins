import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createNotes, DAILY_COPIES, LOAD_COPIES } from "./notes";
import plugin from "./server";

const hosts: { dispose(): Promise<void> }[] = [];
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.dispose();
});

function setup() {
  const { bb, harness } = createFakePluginHost({ pluginId: "project-notes" });
  hosts.push(harness.lifecycle);
  const state = { day: "2026-12-14", warnings: [] as string[] };
  const load = (storage: BbPluginApi["storage"] = bb.storage) =>
    createNotes(storage, { today: () => state.day, warn: (text) => void state.warnings.push(text) });
  const copies = (prefix: string) => {
    const folder = join(bb.storage.experimental_directory(), "copies");
    return existsSync(folder) ? readdirSync(folder).filter((file) => file.startsWith(prefix)).sort() : [];
  };
  return { bb, harness, state, load, copies };
}

it("keeps one note per project, exactly as typed", async () => {
  const notes = await setup().load();
  await notes.save("proj_1", "первая\n\n  с отступом ");
  await notes.save("proj_2", "вторая");
  await notes.save("proj_1", "исправленная\n");

  expect(notes.all()).toEqual({ proj_1: "исправленная\n", proj_2: "вторая" });
});

it("keeps the notes when the plugin is reloaded and announces a save", async () => {
  const { bb, harness } = setup();
  await plugin(bb);
  await harness.behavior.callRpc("save", { projectId: "proj_1", body: "пережить перезагрузку" });
  expect(harness.inspection.realtimeSignals.map((signal) => signal.channel)).toEqual(["notes-changed"]);

  const next = await harness.lifecycle.reload(plugin);

  expect(await next.harness.behavior.callRpc("list", null)).toEqual({ proj_1: "пережить перезагрузку" });
});

it("copies the notes before the first write of a day and keeps the newest copies", async () => {
  const { state, load, copies } = setup();
  const notes = await load();
  await notes.save("proj_1", "первый день");
  expect(copies("daily-")).toEqual([]);

  for (let day = 1; day <= DAILY_COPIES + 2; day += 1) {
    state.day = `2027-01-${String(day).padStart(2, "0")}`;
    await notes.save("proj_1", `день ${day}`);
    await notes.save("proj_1", `день ${day}, ещё раз`);
  }

  expect(copies("daily-")).toHaveLength(DAILY_COPIES);
  expect(copies("daily-")[0]).toBe("daily-2027-01-03.db");
  expect(state.warnings).toEqual([]);
});

it("copies the notes at every load that finds some", async () => {
  const { load, copies } = setup();
  const notes = await load();
  expect(copies("load-")).toEqual([]);
  await notes.save("proj_1", "текст");

  for (let count = 0; count < LOAD_COPIES + 2; count += 1) {
    await load();
    await new Promise((resolve) => setTimeout(resolve, 2));
  }

  expect(copies("load-")).toHaveLength(LOAD_COPIES);
});

it("writes even when the copy cannot be made", async () => {
  const { bb, state, load } = setup();
  await (await load()).save("proj_1", "старый");
  const db = bb.storage.database();
  const broken = { ...bb.storage, database: () => Object.assign(Object.create(db), { prepare: db.prepare.bind(db), backup: () => Promise.reject(new Error("disk full")) }) };
  const notes = await load({ ...broken, migrate: () => undefined, experimental_directory: () => bb.storage.experimental_directory() } as never);
  state.day = "2026-12-15";
  await notes.save("proj_1", "новый");

  expect(notes.all()).toEqual({ proj_1: "новый" });
  expect(state.warnings.some((text) => text.includes("disk full"))).toBe(true);
});
