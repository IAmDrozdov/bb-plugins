import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createTodos, DAILY_COPIES, LOAD_COPIES, MIGRATIONS } from "./todos";

const hosts: { dispose(): Promise<void> }[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const host of hosts.splice(0)) await host.dispose();
});

async function setup(day = "2026-12-14") {
  const { bb, harness } = createFakePluginHost({ pluginId: "today" });
  hosts.push(harness.lifecycle);
  const state = { day, signals: 0, warnings: [] as string[] };
  const load = (migrations?: string[]) =>
    createTodos(
      bb.storage,
      {
        today: () => state.day,
        changed: () => {
          state.signals += 1;
        },
        warn: (text) => void state.warnings.push(text),
      },
      migrations,
    );
  const folder = join(bb.storage.experimental_directory(), "copies");
  /** The finished copies; `everything` lists whatever else lies in the folder too. */
  const everything = () => (existsSync(folder) ? readdirSync(folder).sort() : []);
  const copies = (prefix = "") => everything().filter((file) => file.startsWith(prefix) && file.endsWith(".db"));
  /** The titles a copy of the database holds, in the order they were added. */
  const titlesIn = (file: string) => {
    const Database = bb.storage.database().constructor as new (
      file: string,
      options: object,
    ) => { prepare(sql: string): { all(): { title: string }[] }; close(): void };
    const copy = new Database(join(folder, file), { readonly: true });
    const found = copy
      .prepare("SELECT title FROM todos ORDER BY created_at, rowid")
      .all()
      .map((row) => row.title);
    copy.close();
    return found;
  };
  return { todos: await load(), load, state, copies, everything, titlesIn, folder, bb, harness };
}
const titles = (todos: { title: string }[]) => todos.map((todo) => todo.title);

it("carries an open todo to the next day and leaves a finished one on the day it was finished", async () => {
  const { todos, state } = await setup("2026-12-11");
  const open = await todos.add("написать тесты", state.day);
  const finished = await todos.add("созвон", state.day);
  await todos.setDone(finished.id, true, state.day);
  expect(titles(todos.list("2026-12-11"))).toEqual(["написать тесты", "созвон"]);

  state.day = "2026-12-14";

  expect(todos.list("2026-12-14")).toEqual([
    { id: open.id, title: "написать тесты", done: false, day: "2026-12-11", doneDay: null },
  ]);
  expect(todos.list("2026-12-11")).toEqual([
    { id: open.id, title: "написать тесты", done: false, day: "2026-12-11", doneDay: null },
    { id: finished.id, title: "созвон", done: true, day: "2026-12-11", doneDay: "2026-12-11" },
  ]);
});

it("does not show a todo on a day before it was added", async () => {
  const { todos } = await setup();
  await todos.add("сегодняшняя", "2026-12-14");

  expect(todos.list("2026-12-13")).toEqual([]);
});

it("writes to a past day: a todo added and finished there stays there", async () => {
  const { todos } = await setup();
  const late = await todos.add("забыл записать", "2026-12-13");
  expect(titles(todos.list("2026-12-14"))).toEqual(["забыл записать"]);

  expect(await todos.setDone(late.id, true, "2026-12-13")).toMatchObject({ done: true, doneDay: "2026-12-13" });

  expect(titles(todos.list("2026-12-13"))).toEqual(["забыл записать"]);
  expect(todos.list("2026-12-14")).toEqual([]);
});

it("shows a todo finished later on the earlier day too, with the day it was finished", async () => {
  const { todos } = await setup();
  const todo = await todos.add("долгая", "2026-12-12");
  await todos.setDone(todo.id, true, "2026-12-14");

  expect(todos.list("2026-12-13")).toMatchObject([{ title: "долгая", doneDay: "2026-12-14" }]);
  expect(todos.list("2026-12-15")).toEqual([]);
});

it("moves the finish to an earlier day when the todo is ticked on that day", async () => {
  const { todos } = await setup();
  const todo = await todos.add("долгая", "2026-12-12");
  await todos.setDone(todo.id, true, "2026-12-14");

  expect(await todos.setDone(todo.id, true, "2026-12-13")).toMatchObject({ doneDay: "2026-12-13" });

  expect(todos.list("2026-12-14")).toEqual([]);
});

it("never counts a todo as finished before the day it was added", async () => {
  const { todos } = await setup();
  const todo = await todos.add("ревью", "2026-12-14");

  expect(await todos.setDone(todo.id, true, "2026-12-10")).toMatchObject({ doneDay: "2026-12-14" });
  expect(await todos.setDone(todo.id, false, "2026-12-14")).toMatchObject({ done: false, doneDay: null });
});

it("hides a removed todo from every day and keeps its row", async () => {
  const { todos, bb } = await setup();
  const todo = await todos.add("лишняя", "2026-12-13");

  expect(await todos.remove(todo.id)).toBe(true);

  expect(todos.list("2026-12-13")).toEqual([]);
  expect(todos.list("2026-12-14")).toEqual([]);
  expect(bb.storage.database().prepare("SELECT title FROM todos WHERE removed_at IS NOT NULL").all()).toEqual([
    { title: "лишняя" },
  ]);
});

it("signals every write and answers for a todo that is gone", async () => {
  const { todos, state } = await setup();
  const todo = await todos.add("деплой", state.day);

  expect(await todos.remove(todo.id)).toBe(true);
  expect(state.signals).toBe(2);
  expect(await todos.remove(todo.id)).toBe(false);
  expect(await todos.setDone(todo.id, true, state.day)).toBeNull();
  expect(state.signals).toBe(2);
});

it("keeps both todos when two are added at once, in the order they were added", async () => {
  const { todos, state } = await setup();

  await Promise.all([todos.add("первая", state.day), todos.add("вторая", state.day)]);

  expect(titles(todos.list(state.day))).toEqual(["первая", "вторая"]);
});

it("keeps every todo when the plugin loads again", async () => {
  const { todos, load, state } = await setup();
  await todos.add("пережить перезагрузку", state.day);

  const again = await load();

  expect(titles(again.list(state.day))).toEqual(["пережить перезагрузку"]);
});

const HOUR = 60 * 60_000;

it("copies the database aside when the plugin loads, an hour apart at most, and keeps the newest", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 14, 9, 0)));
  const { todos, load, state, copies, everything, titlesIn } = await setup();
  await load();
  // Nothing to keep while there are no todos.
  expect(everything()).toEqual([]);
  await todos.add("первая", state.day);

  await load();
  // Ten minutes later is too soon for another one.
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 14, 9, 10)));
  await load();
  expect(copies("load-")).toEqual(["load-2026-12-14T09-00-00-000Z.db"]);
  expect(titlesIn("load-2026-12-14T09-00-00-000Z.db")).toEqual(["первая"]);

  for (let index = 1; index <= LOAD_COPIES + 2; index += 1) {
    vi.setSystemTime(Date.UTC(2026, 11, 14, 9, 0) + index * (HOUR + 1));
    await load();
  }

  expect(copies("load-")).toHaveLength(LOAD_COPIES);
  // The oldest copy is gone, with the files SQLite left beside it when the test opened it.
  expect(everything().filter((file) => file.startsWith("load-2026-12-14T09-00"))).toEqual([]);
  expect(state.warnings).toEqual([]);
});

it("keeps the todos, and a copy that is never pruned, when a new migration arrives", async () => {
  const { todos, load, state, copies, titlesIn, bb } = await setup();
  await todos.add("до миграции", state.day);
  await load();
  expect(copies("schema-")).toEqual([]);

  const next = await load([...MIGRATIONS, "ALTER TABLE todos ADD COLUMN note TEXT"]);

  expect(copies("schema-")).toEqual([`schema-${MIGRATIONS.length}.db`]);
  expect(titlesIn(`schema-${MIGRATIONS.length}.db`)).toEqual(["до миграции"]);
  expect(titles(next.list(state.day))).toEqual(["до миграции"]);
  expect(bb.storage.database().prepare("SELECT note FROM todos").all()).toEqual([{ note: null }]);
});

it("copies the database aside before the first write of each day, as the day before left it", async () => {
  const { todos, state, copies, titlesIn } = await setup("2026-12-11");
  await todos.add("пятница", state.day);
  await todos.add("ещё пятница", state.day);
  // Nothing to keep before the very first todo.
  expect(copies("daily-")).toEqual([]);

  state.day = "2026-12-14";
  await todos.add("понедельник", state.day);
  await todos.add("ещё понедельник", state.day);

  expect(copies("daily-")).toEqual(["daily-2026-12-14.db"]);
  expect(titlesIn("daily-2026-12-14.db")).toEqual(["пятница", "ещё пятница"]);
});

it("keeps a bounded number of daily copies", async () => {
  const { todos, state, copies } = await setup("2026-11-01");
  await todos.add("первая", state.day);

  for (let date = 2; date <= DAILY_COPIES + 4; date += 1) {
    state.day = `2026-11-${String(date).padStart(2, "0")}`;
    await todos.add(`день ${date}`, state.day);
  }

  expect(copies("daily-")).toHaveLength(DAILY_COPIES);
  expect(copies("daily-").at(-1)).toBe(`daily-2026-11-${DAILY_COPIES + 4}.db`);
});

it("still writes when the day's copy cannot be made, and makes it on the next write", async () => {
  const { todos, state, everything, folder } = await setup("2026-12-11");
  await todos.add("пятница", state.day);
  state.day = "2026-12-14";
  // A file sits where the copies folder should be.
  rmSync(folder, { recursive: true, force: true });
  writeFileSync(folder, "not a folder");

  await todos.add("понедельник", state.day);

  expect(titles(todos.list(state.day))).toEqual(["пятница", "понедельник"]);
  expect(state.warnings).toHaveLength(1);

  rmSync(folder);
  await todos.add("ещё понедельник", state.day);

  expect(everything()).toEqual(["daily-2026-12-14.db"]);
  expect(state.warnings).toHaveLength(1);
});

it("does not take a copy that stopped halfway for a finished one", async () => {
  const { todos, state, everything, bb } = await setup("2026-12-11");
  await todos.add("пятница", state.day);
  state.day = "2026-12-14";
  const db = bb.storage.database();
  const backup = db.backup.bind(db);
  // The first copy writes part of the file and fails.
  db.backup = ((file: string) => {
    writeFileSync(file, "half");
    db.backup = backup;
    return Promise.reject(new Error("disk full"));
  }) as typeof db.backup;

  await todos.add("понедельник", state.day);
  expect(everything()).toEqual([]);

  await todos.add("ещё понедельник", state.day);
  expect(everything()).toEqual(["daily-2026-12-14.db"]);
});
