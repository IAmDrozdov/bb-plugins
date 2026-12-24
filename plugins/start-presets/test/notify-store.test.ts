import assert from "node:assert/strict";
import { test } from "node:test";
import { createModeStore } from "../notify-store.ts";
import type { NotifyMode } from "../notify.ts";

const flush = () => new Promise((resolve) => setImmediate(resolve));

function server(initial: NotifyMode) {
  const pending: { answer: () => void; fail: () => void }[] = [];
  const written: NotifyMode[] = [];
  let mode = initial;
  const wait = <T>(value: () => T) => new Promise<T>((resolve, reject) => pending.push({ answer: () => resolve(value()), fail: () => reject(new Error("down")) }));
  const calls = {
    // The value is taken when the read starts, so a late answer is an old one.
    read: () => ((old) => wait(() => old))(mode),
    write: (next: NotifyMode) => (written.push(next), wait(() => (mode = next))),
  };
  const next = async (how: "answer" | "fail" = "answer") => {
    pending.shift()![how]();
    await flush();
  };
  return { calls, written, next, pending };
}

test("quick clicks end at the last one and skip those between", async () => {
  const { calls, written, next, pending } = server("all");
  const store = createModeStore();
  const shown: (NotifyMode | null)[] = [];
  store.subscribe(() => shown.push(store.get().mode));
  void store.choose("off", calls);
  void store.choose("all", calls);
  void store.choose("blocked", calls);
  await next();
  await next();
  assert.deepEqual(written, ["off", "blocked"]);
  assert.deepEqual(shown, ["off", "all", "blocked"]);
  assert.equal(pending.length, 0);
});

test("a read that began before a click changes nothing", async () => {
  const { calls, next } = server("off");
  const store = createModeStore();
  void store.load(calls);
  void store.choose("blocked", calls);
  await next();
  assert.equal(store.get().mode, "blocked");
  await next();
  assert.equal(store.get().mode, "blocked");
});

test("a failed write shows what the server has", async () => {
  const { calls, next } = server("all");
  const store = createModeStore();
  const click = store.choose("off", calls);
  const refused = assert.rejects(click, /down/);
  await next("fail");
  await next();
  await refused;
  assert.equal(store.get().mode, "all");
});

test("a failed first read can be tried again, a later one keeps the mode", async () => {
  const { calls, next } = server("blocked");
  const store = createModeStore();
  void store.load(calls);
  await next("fail");
  assert.deepEqual(store.get(), { mode: null, failed: true });
  void store.load(calls);
  await next();
  void store.load(calls);
  await next("fail");
  assert.deepEqual(store.get(), { mode: "blocked", failed: false });
});
