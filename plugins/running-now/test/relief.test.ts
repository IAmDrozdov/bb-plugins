import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, test } from "vitest";
import type { Container, Job } from "../host-contract";
import { createRelief, type ReliefDeps } from "../relief";
import { createStore } from "../store";

const disposals: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
});
const job = (threadId: string, pid: number, cpu = 0): Job => ({ threadId, pid, startedAt: "x", name: "x", count: 1, cpu, pids: [pid], kind: "agent" });
const box = (name: string): Container => ({ id: name.padEnd(12, "0"), name, project: null, folder: null, cpu: 0, mem: 1 });

function setup(over: Partial<ReliefDeps> = {}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "running-now" });
  disposals.push(() => harness.lifecycle.dispose());
  const log: string[] = [];
  const world = { now: 1_000_000, running: ["a", "b"], apps: ["com.acme.chat", "com.docker.docker"], boxes: ["task101-pg", "task101-redis"] };
  const store = createStore(bb.storage);
  const deps: ReliefDeps = {
    store,
    running: async () => world.running,
    scan: async () => ({ supported: true, cores: 8, jobs: [job("a", 1), job("b", 2), job("old", 3)] }),
    threads: async () => [
      { id: "a", title: "[TASK-101] Cart", parentId: null, branch: null, worktree: null, createdAt: 1, waits: false },
      { id: "b", title: "Search", parentId: null, branch: null, worktree: null, createdAt: 1, waits: false },
      { id: "old", title: "[TASK-102] Old child", parentId: "a", branch: null, worktree: null, createdAt: 1, waits: false },
      { id: "new", title: "New child", parentId: "old", branch: null, worktree: null, createdAt: 2_000_000, waits: false },
    ],
    game: async () => ({ key: "1@x", name: "Acme Quest", pids: [9] }),
    surroundings: async () => ({ apps: world.apps.map((id) => ({ id, name: id.split(".")[2]!, pids: [5] })), containers: world.boxes.map(box), window: [7] }),
    slow: async (ids, on) => void log.push(`${on ? "slow" : "normal"} ${ids}`),
    containers: async (ids, action) => {
      log.push(`${action} ${ids.length}`);
      if (action === "stop") world.boxes = world.boxes.filter((name) => !ids.includes(box(name).id));
      else world.boxes = ["task101-pg", "task101-redis"];
      return { failed: [], missing: [] };
    },
    apps: async (ids, action) => {
      log.push(`${action} ${ids}`);
      world.apps = action === "quit" ? world.apps.filter((id) => !ids.includes(id)) : [...world.apps, ...ids];
      return { left: [] };
    },
    pause: async (ids) => {
      log.push(`pause ${ids}`);
      for (const id of ids) store.save({ threadId: id, title: id, parentId: null, wasRunning: true, pausedAt: world.now, ended: [], state: "paused", error: null });
      return { failed: [] };
    },
    resume: async (ids) => {
      log.push(`resume ${ids}`);
      for (const id of ids) store.remove(id);
    },
    unload: async (ids) => {
      log.push(`unload ${ids}`);
      return [];
    },
    busyCpu: async () => 10,
    changed: () => undefined,
    warn: (text) => void log.push(`warn ${text}`),
    now: () => world.now,
    ...over,
  };
  return { bb, store, log, world, relief: createRelief(deps) };
}
const stop = (id: string) => ({ id, mode: "stop" as const });
const soft = (id: string) => ({ id, mode: "soft" as const });
const rowsOf = (store: ReturnType<typeof createStore>) => store.relief().map((row) => [row.id, row.mode]);
const before = { cpu: 2, mem: 3, gpu: 40 };

test("lets go of threads, then their stands, then apps, Docker last, and brings all back the other way", async () => {
  const { relief, log } = setup();
  await relief.apply([soft("window"), stop("thread:a"), soft("thread:b"), stop("app:com.docker.docker"), stop("app:com.acme.chat"), { id: "thread:old", mode: "keep" }], before);
  expect(log).toEqual(["slow b", "pause a", "stop 2", "quit com.acme.chat", "quit com.docker.docker"]);
  const { on, items } = await relief.read();
  expect(on).toMatchObject({ game: "Acme Quest", before });
  expect(on!.rows.map((row) => [row.id, row.mode])).toEqual([["window", "soft"], ["thread:b", "soft"], ["thread:a", "stop"], ["stand:task101", "stop"], ["app:com.acme.chat", "stop"], ["app:com.docker.docker", "stop"]]);
  expect(items.map((item) => item.id)).toEqual(["thread:old"]);
  expect(relief.isStill()).toBe(true);

  log.length = 0;
  await relief.undo(null);
  expect(log).toEqual(["normal b", "open com.docker.docker", "start 2", "resume a", "open com.acme.chat"]);
  expect((await relief.read()).on).toBeNull();
  expect(relief.isStill()).toBe(false);
});

test("one thing goes back alone, and the mode stays for the rest", async () => {
  const { relief, log } = setup();
  await relief.apply([soft("window"), soft("thread:a")], null);
  await relief.undo(["thread:a"]);
  expect(log).toEqual(["slow a", "normal a"]);
  expect((await relief.read()).on!.rows.map((row) => row.id)).toEqual(["window"]);
});

test("a restart keeps the journal, and new processes of a slowed thread are slowed again", async () => {
  const { relief, bb, log } = setup();
  await relief.apply([soft("thread:a"), stop("thread:b")], before);
  const again = createStore(bb.storage);
  expect(again.reliefState()).toEqual({ since: 1_000_000, game: "Acme Quest", before });
  expect(again.relief().map((row) => [row.id, row.mode])).toEqual([["thread:a", "soft"], ["thread:b", "stop"]]);
  log.length = 0;
  await relief.sweep();
  expect(log).toEqual(["slow a"]);
});

test("what the user brought back by hand leaves the journal", async () => {
  const { relief, world } = setup();
  await relief.apply([stop("stand:task101"), stop("app:com.acme.chat")], null);
  world.apps.push("com.acme.chat");
  world.boxes = ["task101-pg", "task101-redis"];
  world.now += 60_000;
  expect((await relief.read()).on).toBeNull();
});

test("an app that stays open is reported and not remembered as closed", async () => {
  const { relief } = setup({ apps: async (ids) => ({ left: ids }) });
  await relief.apply([stop("app:com.acme.chat")], null);
  const view = await relief.read();
  expect(view.on).toBeNull();
  expect(view.problems).toEqual(["chat не закрылся: возможно, спрашивает о несохранённом"]);
});

test("a stand that does not start stays in the journal with the reason", async () => {
  const { relief, world } = setup({
    containers: async (ids, action) => {
      if (action === "stop") world.boxes = [];
      return action === "stop" ? { failed: [], missing: [] } : { failed: [ids[0]!], missing: [ids[1]!] };
    },
  });
  await relief.apply([stop("thread:a")], null);
  await relief.undo(null);
  const { on, problems } = await relief.read();
  expect(on!.rows).toMatchObject([{ id: "stand:task101", error: "Не запустились: task101-pg" }]);
  expect(problems).toEqual(["Контейнеров уже нет: task101-redis"]);
});

test("remembers the choice for an app, on and off, and never touches what it does not know", async () => {
  const { relief, log } = setup();
  await relief.apply([{ ...stop("app:com.acme.chat"), byHand: true }, stop("app:com.evil.app"), stop("thread:zzz")], null);
  expect(log).toEqual(["quit com.acme.chat"]);
  await relief.undo(null);
  const preset = async () => (await relief.read()).items.find((item) => item.id === "app:com.acme.chat")!.presets.work;
  expect(await preset()).toBe("stop");
  // A preset that leaves apps alone is not a choice about this one.
  await relief.apply([soft("window"), { id: "app:com.acme.chat", mode: "keep" }], null);
  await relief.undo(null);
  expect(await preset()).toBe("stop");
  await relief.apply([soft("window"), { id: "app:com.acme.chat", mode: "keep", byHand: true }], null);
  await relief.undo(null);
  expect(await preset()).toBe("keep");
});

test("an undo pressed during the work waits for it", async () => {
  const { relief, log } = setup();
  const first = relief.apply([soft("thread:a")], null);
  await Promise.all([first, relief.undo(null)]);
  expect(log).toEqual(["slow a", "normal a"]);
  expect((await relief.read()).on).toBeNull();
});

test("a finished thread is only unloaded: its messages do not wait, and one that wakes goes on slowly with its stand", async () => {
  const { relief, store, log, world } = setup();
  world.boxes = ["task102-pg"];
  await relief.apply([soft("thread:a"), stop("thread:old")], null);
  expect(log).toEqual(["slow a", "unload old", "stop 1"]);
  expect(store.rows()).toEqual([]);
  expect((await relief.read()).on!.rows.map((row) => [row.id, row.mode, row.held])).toEqual([["thread:a", "soft", false], ["thread:old", "stop", false], ["stand:task102", "stop", false]]);

  log.length = 0;
  world.running = ["a", "b", "old"];
  await relief.sweep();
  expect(log).toEqual(["start 1", "slow a,old"]);
  expect(store.relief().map((row) => [row.id, row.mode])).toEqual([["thread:a", "soft"], ["thread:old", "soft"]]);
});

test("a child started during the mode is slowed with its parent, one the user left alone is not", async () => {
  const { relief, log, world } = setup();
  await relief.apply([soft("thread:a")], null);
  log.length = 0;
  world.running = ["a", "b", "old", "new"];
  await relief.sweep();
  expect(log).toEqual(["slow a,new"]);
});

test("an unloaded thread goes back without a message to it", async () => {
  const { relief, log } = setup();
  await relief.apply([stop("thread:old")], null);
  log.length = 0;
  await relief.undo(null);
  expect(log).toEqual([]);
  expect((await relief.read()).on).toBeNull();
});

test("a thread that got work between the look and the click is not cut off", async () => {
  const { relief, log, world } = setup({ slow: async (ids) => void (log.push(`slow ${ids}`), (world.running = ["a", "b", "old"])) });
  await relief.apply([soft("thread:a"), stop("thread:old")], null);
  expect(log).toEqual(["slow a", "unload "]);
  await relief.sweep();
  expect((await relief.read()).on!.rows.map((row) => [row.id, row.mode])).toEqual([["thread:a", "soft"], ["thread:old", "soft"]]);
});

test("the mode does not end half-way when the first thing refuses", async () => {
  const { relief } = setup({ apps: async (ids) => ({ left: ids.filter((id) => id !== "com.docker.docker") }) });
  await relief.apply([stop("app:com.acme.chat"), stop("app:com.docker.docker")], before);
  expect((await relief.read()).on).toMatchObject({ before, rows: [{ id: "app:com.docker.docker" }] });
});

test("an undo pressed during a sweep comes after it, and nothing is slowed again", async () => {
  let free = () => {};
  const { relief, log, store } = setup({
    slow: async (ids, on) => {
      if (on && log.length > 0) await new Promise<void>((resolve) => (free = resolve));
      log.push(`${on ? "slow" : "normal"} ${ids}`);
    },
  });
  await relief.apply([soft("thread:a")], null);
  const sweep = relief.sweep();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const undo = relief.undo(null);
  expect((await relief.state()).busy).toBe(true);
  free();
  await Promise.all([sweep, undo]);
  expect(log).toEqual(["slow a", "slow a", "normal a"]);
  expect([store.relief(), store.reliefState()]).toEqual([[], null]);
});

test("a thread offered as finished that works by now is slowed, not stopped", async () => {
  const { relief, log, world } = setup();
  world.running = ["a", "b", "old"];
  await relief.apply([{ ...stop("thread:old"), working: false }, { ...stop("thread:b"), working: true }], null);
  expect(log).toEqual(["slow old", "pause b"]);
  expect((await relief.read()).problems).toEqual(["«[TASK-102] Old child» снова работает: замедлен, а не остановлен"]);
});

test("a stand stopped twice keeps everything it had, and one that did not answer in time stays on the list", async () => {
  const { relief, store, world } = setup({ containers: async (ids) => ((world.boxes = []), { failed: ids.slice(1), missing: [] }) });
  await relief.apply([stop("stand:task101"), stop("thread:a")], null);
  const names = () => store.relief().find((row) => row.id === "stand:task101")!.containers.map((each) => each.name);
  expect(names()).toEqual(["task101-pg", "task101-redis"]);
  world.boxes = ["task101-pg"];
  await relief.apply([stop("thread:b"), stop("stand:task101"), stop("thread:old")], null);
  expect(names()).toEqual(["task101-pg", "task101-redis"]);
});

test("a thread brought back alone gets its stand, and is not slowed again for its parent", async () => {
  const { relief, log, world, store } = setup();
  await relief.apply([stop("thread:a"), soft("thread:b")], null);
  log.length = 0;
  await relief.undo(["thread:a"]);
  expect(log).toEqual(["start 2", "resume a"]);

  world.running = ["b", "new"];
  await relief.apply([soft("thread:old")], null);
  await relief.sweep();
  expect(rowsOf(store)).toContainEqual(["thread:new", "soft"]);
  await relief.undo(["thread:new"]);
  await relief.sweep();
  expect(rowsOf(store)).not.toContainEqual(["thread:new", "soft"]);
});

test("a stopped thread the user wrote to goes on slowly, with its stand", async () => {
  const { relief, log, store } = setup();
  await relief.apply([stop("thread:a")], null);
  log.length = 0;
  store.remove("a");
  await relief.sweep();
  expect(log).toEqual(["start 2", "slow a"]);
  expect(rowsOf(store)).toEqual([["thread:a", "soft"]]);
});

test("what fails to go back stays with the reason, and the rest goes back", async () => {
  const { relief, log } = setup({
    slow: async (_ids, on) => {
      if (!on) throw new Error("no machine");
    },
  });
  await relief.apply([soft("window"), soft("thread:b"), stop("app:com.acme.chat")], null);
  log.length = 0;
  await relief.undo(null);
  expect(log).toEqual(["warn game mode, undo: no machine", "open com.acme.chat"]);
  expect((await relief.read()).on!.rows).toMatchObject([{ id: "thread:b", error: "no machine" }]);
});

test("a thread that goes back alone opens the closed Docker for its stand, one that wakes too", async () => {
  const { relief, log, world } = setup();
  await relief.apply([stop("thread:a"), stop("app:com.docker.docker")], null);
  log.length = 0;
  await relief.undo(["thread:a"]);
  expect(log).toEqual(["open com.docker.docker", "start 2", "resume a"]);
  expect((await relief.read()).on).toBeNull();

  world.boxes = ["task102-pg"];
  await relief.apply([stop("thread:old"), stop("app:com.docker.docker")], null);
  log.length = 0;
  world.running = ["a", "b", "old"];
  await relief.sweep();
  expect(log).toEqual(["open com.docker.docker", "start 1", "slow old"]);
});

test("an app that does not open twice leaves the list, and says so", async () => {
  const { relief } = setup({ apps: async (ids, action) => ({ left: action === "open" ? ids : [] }) });
  await relief.apply([stop("app:com.acme.chat")], null);
  await relief.undo(null);
  expect((await relief.read()).on!.rows).toMatchObject([{ error: "Не открылось" }]);
  await relief.undo(null);
  const { on, problems } = await relief.read();
  expect([on, problems]).toEqual([null, ["chat: не запускается и со второго раза, в списке больше нет"]]);
});

test("a Docker that does not open is tried once per undo", async () => {
  const { relief, log } = setup({ apps: async (ids, action) => (log.push(`${action} ${ids}`), { left: action === "open" ? ids : [] }) });
  await relief.apply([stop("thread:a"), stop("app:com.docker.docker")], null);
  log.length = 0;
  await relief.undo(null);
  expect(log.filter((line) => line.startsWith("open"))).toEqual(["open com.docker.docker"]);
  expect((await relief.read()).on!.rows).toMatchObject([{ id: "app:com.docker.docker", error: "Не открылось" }]);
});
