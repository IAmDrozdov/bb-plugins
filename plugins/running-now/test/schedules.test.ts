import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, test, vi } from "vitest";
import { createSchedules, readAutomations, type Automation } from "../schedules";
import { createStore } from "../store";

const disposals: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
});

function setup(over: { onCall?: (action: string, id: string) => Promise<void> | void; onList?: () => Promise<void> | void; startedAt?: number } = {}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "running-now" });
  disposals.push(() => harness.lifecycle.dispose());
  const log: string[] = [];
  let now = 1_000;
  const all: Automation[] = [
    { id: "daily", projectId: "p", name: "Daily", enabled: true, trigger: { triggerType: "schedule" }, nextRunAt: 5_000 },
    { id: "once", projectId: "p", name: "Once", enabled: true, trigger: { triggerType: "once", runAt: 3_000 }, nextRunAt: 3_000 },
    { id: "off", projectId: "p", name: "Off", enabled: false, trigger: { triggerType: "schedule" }, nextRunAt: null },
  ];
  const runs = new Map<string, number>();
  const broken: string[] = [];
  const store = createStore(bb.storage);
  const schedules = createSchedules({
    store,
    list: async () => (await over.onList?.(), { readable: all.map((each) => ({ ...each })), broken }),
    lastRun: async ({ automationId }) => runs.get(automationId) ?? null,
    async turn(on, { automationId }) {
      const action = on ? "resume" : "pause";
      log.push(`${action} ${automationId}`);
      await over.onCall?.(action, automationId);
      all.find((each) => each.id === automationId)!.enabled = on;
    },
    async start({ automationId }, key) {
      log.push(`run ${automationId} ${key}`);
      return over.startedAt ?? now;
    },
    changed: () => undefined,
    warn: (text) => void log.push(`warn ${text}`),
    now: () => now,
  });
  return { bb, all, runs, broken, log, store, schedules, at: (time: number) => (now = time) };
}
const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

test("only automations that are on are paused, they outlive a restart and all go on again", async () => {
  const { bb, log, store, schedules } = setup();
  expect(await schedules.pause(["daily", "once", "off"])).toEqual({ paused: 2, failed: [] });
  expect((await schedules.read()).on).toEqual([]);
  expect(createStore(bb.storage).schedules()).toEqual(store.schedules());
  expect(store.schedules().map((row) => [row.id, row.runAt])).toEqual([["daily", null], ["once", 3_000]]);
  await schedules.resume(null);
  expect(log).toEqual(["pause daily", "pause once", "resume daily", "resume once"]);
  expect([ids(store.schedules()), ids((await schedules.read()).on)]).toEqual([[], ["daily", "once"]]);
});

test("one whose only time has passed is never started by resuming everything", async () => {
  const { log, store, schedules, at } = setup();
  await schedules.pause(["daily", "once"]);
  at(3_000);
  await schedules.resume(null);
  expect([log.slice(2), ids(store.schedules())]).toEqual([["resume daily"], ["once"]]);
  await schedules.run("once");
  expect([log.slice(3), ids(store.schedules())]).toEqual([["run once pause-1000"], []]);
});

test("a row goes when the user has turned its automation on, run it or deleted it elsewhere", async () => {
  const { all, runs, store, schedules, at } = setup();
  await schedules.pause(["daily", "once"]);
  await schedules.read();
  expect(ids(store.schedules())).toEqual(["daily", "once"]);
  all[0]!.enabled = true;
  // bb notes a run by hand only among the runs.
  runs.set("once", 3_500);
  at(4_000);
  await schedules.read();
  expect(store.schedules()).toEqual([]);
  await schedules.pause(["daily"]);
  all.splice(0, 1);
  await schedules.read();
  expect(store.schedules()).toEqual([]);
});

test("a list read while the pause is on its way does not drop the row", async () => {
  let go = () => undefined as void;
  const { store, schedules } = setup({ onCall: (action) => (action === "pause" ? new Promise<void>((resolve) => (go = resolve)) : undefined) });
  const pausing = schedules.pause(["daily"]);
  await vi.waitFor(() => expect(ids(store.schedules())).toEqual(["daily"]));
  const view = await schedules.read();
  expect([ids(view.on), ids(view.paused)]).toEqual([["once"], ["daily"]]);
  go();
  await pausing;
  expect(ids(store.schedules())).toEqual(["daily"]);
});

test("a failed call leaves no false row, and a failed resume says why", async () => {
  let broken = "pause";
  const { store, schedules } = setup({
    onCall(action) {
      if (action === broken) throw new Error("no");
    },
  });
  expect(await schedules.pause(["daily"])).toEqual({ paused: 0, failed: ["Daily"] });
  // Listed until a read shows that it is still on: the answer may be all that was lost.
  expect(store.schedules()[0]!.error).toBe("no");
  expect(ids((await schedules.read()).on)).toContain("daily");
  expect(store.schedules()).toEqual([]);
  broken = "resume";
  await schedules.pause(["daily"]);
  await schedules.resume(["daily"]);
  expect(store.schedules()[0]!.error).toBe("no");
});

test("one run by hand during the pause is not run a second time", async () => {
  const { log, runs, store, schedules, at } = setup();
  await schedules.pause(["once"]);
  at(4_000);
  runs.set("once", 3_500);
  await expect(schedules.run("once")).rejects.toThrow("уже запускалось");
  expect([log, store.schedules()]).toEqual([["pause once"], []]);
});

test("a pause pressed before the resume has ended is the one that counts", async () => {
  let go = () => undefined as void;
  const { log, all, store, schedules } = setup({ onCall: (action) => (action === "resume" ? new Promise<void>((resolve) => (go = resolve)) : undefined) });
  await schedules.pause(["daily"]);
  const resuming = schedules.resume(["daily"]);
  const pausing = schedules.pause(["daily"]);
  await vi.waitFor(() => expect(log).toHaveLength(2));
  go();
  await Promise.all([resuming, pausing]);
  expect([log, all[0]!.enabled, ids(store.schedules())]).toEqual([["pause daily", "resume daily", "pause daily"], false, ["daily"]]);
});

test("a paused one follows a new time and name", async () => {
  const { all, store, schedules, at } = setup();
  await schedules.pause(["once"]);
  at(4_000);
  Object.assign(all[1]!, { name: "Moved", trigger: { triggerType: "once", runAt: 9_000 } });
  await schedules.read();
  expect(store.schedules()[0]).toMatchObject({ name: "Moved", runAt: 9_000 });
});

test("a broken automation hides neither the others nor its own row", async () => {
  const good = { id: "a", projectId: "p", name: "A", enabled: true, trigger: { triggerType: "schedule" }, nextRunAt: 1, extra: 1 };
  const listed = readAutomations({ automations: [{ automation: good }, { automation: { id: "b", problem: "invalid-stored-data" } }] });
  expect([ids(listed.readable), listed.broken]).toEqual([["a"], ["b"]]);
  const { all, broken, store, schedules } = setup();
  await schedules.pause(["daily"]);
  broken.push(all.splice(0, 1)[0]!.id);
  await schedules.read();
  expect(ids(store.schedules())).toEqual(["daily"]);
});

test("a list that cannot be read keeps the rows and says why", async () => {
  let fails = false;
  const { store, schedules } = setup({
    onList() {
      if (fails) throw new Error("no answer");
    },
  });
  await schedules.pause(["daily"]);
  fails = true;
  expect(await schedules.read()).toEqual({ on: [], paused: store.schedules(), problem: "no answer" });
  expect(await schedules.pause(["once"])).toEqual({ paused: 0, failed: ["расписания"] });
});

test("a run by hand before its time does not replace the one that is due", async () => {
  const { runs, store, schedules, at } = setup();
  await schedules.pause(["once"]);
  runs.set("once", 2_000);
  at(2_500);
  await schedules.read();
  expect(ids(store.schedules())).toEqual(["once"]);
});

test("an old run that still goes is not taken for a new one", async () => {
  const { store, schedules, at } = setup({ startedAt: 900 });
  await schedules.pause(["once"]);
  at(4_000);
  await expect(schedules.run("once")).rejects.toThrow("прошлый запуск");
  expect(ids(store.schedules())).toEqual(["once"]);
});
