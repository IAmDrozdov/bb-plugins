import { expect, test } from "vitest";
import type { Container, Job } from "../host-contract";
import { buildItems, findStands, namesTask, standsToStop, type ThreadPlace } from "../relief-items";

const thread = (id: string, title: string, over: Partial<ThreadPlace> = {}): ThreadPlace => ({ id, title, parentId: null, branch: null, worktree: null, createdAt: 1, waits: false, ...over });
const box = (name: string, over: Partial<Container> = {}): Container => ({ id: name.padEnd(12, "0"), name, project: null, folder: null, cpu: 1, mem: 100, ...over });
const job = (threadId: string, pids: number[], cpu = 0, kind: Job["kind"] = "agent"): Job => ({ threadId, pid: pids[0]!, startedAt: "x", name: "x", count: pids.length, cpu, pids, kind });
const build = (over: Partial<Parameters<typeof buildItems>[0]>) => buildItems({ running: [], jobs: [], threads: new Map(), stands: [], apps: [], window: [], busyCpu: 10, taken: new Set(), paused: new Set(), choice: () => null, ...over });

test("a number tells the task, not a part of it", () => {
  expect([namesTask("task101", "[TASK-101] Cart"), namesTask("task101", "fix/task_101-cart"), namesTask("task10", "TASK-101"), namesTask("task101", "MYTASK-101"), namesTask("redis", "redis 7")]).toEqual([true, true, false, false, false]);
});

test("containers are grouped by project, by task and by a shared name, and find their threads", () => {
  const threads = [thread("a", "[TASK-101] Cart"), thread("b", "Shop", { worktree: "/w/shop" }), thread("c", "Main checkout")];
  const stands = findStands([box("task101-pg"), box("task101-redis"), box("shop-db-1", { project: "shop", folder: "/w/shop/deploy" }), box("demo-app-pg"), box("demo-app-web"), box("lonely")], threads);
  expect(stands.map((stand) => [stand.name, stand.containers.length, stand.threads.map((each) => each.id)])).toEqual([["task101", 2, ["a"]], ["shop", 1, ["b"]], ["demo-app", 2, []], ["lonely", 1, []]]);
});

test("a working thread goes on slowly, a finished one stops, and children follow their parents", () => {
  const threads = new Map([thread("root", "Root"), thread("kid", "Kid", { parentId: "root" }), thread("done", "Done"), thread("tests", "Tests")].map((each) => [each.id, each]));
  const items = build({ running: ["root", "kid"], jobs: [job("root", [1, 2]), job("kid", [3]), job("done", [4]), job("done", [8], 1, "job"), job("tests", [5], 90, "job"), job("done", [6], 0, "terminal"), job("gone", [7])], threads });
  expect(items.filter((item) => item.kind === "thread").map((item) => [item.title, item.depth, item.working, item.presets.work, item.pids, item.can.includes("soft")])).toEqual([
    ["Root", 0, true, "soft", [1, 2], true],
    ["Kid", 1, true, "soft", [3], true],
    ["Tests", 0, true, "soft", [5], true],
    ["Done", 0, false, "stop", [4], false],
  ]);
});

test("a stand is listed with its thread, or alone when nobody works with it", () => {
  const threads = [thread("a", "[TASK-101] Cart"), thread("b", "[TASK-102] Search")];
  const stands = findStands([box("task101-pg"), box("task102-pg")], threads);
  const items = build({ jobs: [job("a", [1])], threads: new Map(threads.map((each) => [each.id, each])), stands });
  expect(items.find((item) => item.id === "thread:a")).toMatchObject({ stands: [{ name: "task101", containers: 1 }], mem: 100 });
  expect(items.find((item) => item.id === "stand:task102")).toMatchObject({ owner: "[TASK-102] Search", presets: { work: "stop" }, can: ["keep", "stop"] });
  expect(items.some((item) => item.id === "stand:task101")).toBe(false);
});

test("a stand two threads share stops only with both, and is counted once", () => {
  const threads = [thread("a", "[TASK-101] Cart"), thread("b", "[TASK-101] Review")];
  const stands = findStands([box("task101-pg")], threads);
  const listed = new Set(["a", "b"]);
  expect(standsToStop(stands, new Set(["a"]), listed)).toEqual([]);
  expect(standsToStop(stands, new Set(["a", "b"]), listed)).toHaveLength(1);
  const items = build({ jobs: [job("a", [1]), job("b", [2])], threads: new Map(threads.map((each) => [each.id, each])), stands });
  expect(items.filter((item) => item.kind === "thread").map((item) => item.mem)).toEqual([100, 0]);
});

test("an app stays unless the user chose otherwise before, and what is taken is not offered again", () => {
  const apps = [{ id: "com.acme.chat", name: "Chat", pids: [1] }, { id: "com.acme.mail", name: "Mail", pids: [2] }];
  const items = build({ apps, choice: (id) => (id === "app:com.acme.mail" ? "stop" : null) });
  expect(items.filter((item) => item.kind === "app").map((item) => [item.title, item.presets.work, item.presets.game])).toEqual([["Chat", "keep", "keep"], ["Mail", "stop", "stop"]]);
  expect(build({ apps, taken: new Set(["window", "app:com.acme.chat"]) }).map((item) => item.id)).toEqual(["app:com.acme.mail"]);
});

test("a thread that waits for a background command or an answer is not a finished one", () => {
  const items = build({ jobs: [job("a", [1])], threads: new Map([["a", thread("a", "Waits", { waits: true })]]) });
  expect(items.find((item) => item.id === "thread:a")).toMatchObject({ working: true, presets: { work: "soft" } });
});

test("a stand whose thread waits without a process stays while the user works", () => {
  const threads = [thread("a", "[TASK-101] Cart", { waits: true }), thread("b", "[TASK-101] Review")];
  const stands = findStands([box("task101-pg")], threads);
  const items = build({ threads: new Map(threads.map((each) => [each.id, each])), stands });
  expect(items.find((item) => item.id === "stand:task101")).toMatchObject({ working: true, owner: "[TASK-101] Cart", presets: { work: "keep", game: "stop" } });
  expect(standsToStop(stands, new Set(["b"]), new Set(["b"]))).toEqual([]);
});

test("a thread the user has paused is offered only while its processes keep the CPU busy, and only to slow them", () => {
  const threads = new Map([thread("a", "Tests"), thread("b", "Quiet")].map((each) => [each.id, each]));
  const items = build({ threads, jobs: [job("a", [1], 90, "job"), job("b", [2], 1, "job")], paused: new Set(["a", "b"]) });
  expect(items.filter((item) => item.kind === "thread").map((item) => [item.title, item.can, item.presets, item.pids])).toEqual([["Tests", ["keep", "soft"], { work: "soft", game: "soft" }, [1]]]);
});
