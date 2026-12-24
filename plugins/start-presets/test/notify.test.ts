import assert from "node:assert/strict";
import { test } from "node:test";
import { createNotifyWatch, PATIENCE_MS, QUIET_MS, type Verdict, type Wait } from "../notify-watch.ts";
import { isOurs, leaveMode, modeOf, switchMode, type NotifySettings, type Saved } from "../notify.ts";

const mine: NotifySettings = { mobileEnabled: true, webEnabled: false, desktopEnabled: true, defaultLevel: "all", childLevel: "input-only" };

test("every way round the modes ends at the user's own settings", () => {
  for (const path of [["off", "all"], ["blocked", "all"], ["off", "blocked", "off", "all"], ["blocked", "blocked", "off", "off", "all"]] as const) {
    let now = mine;
    let saved: Saved | null = null;
    for (const mode of path) {
      ({ next: now, saved } = switchMode(mode, now, saved));
      assert.equal(modeOf(now, saved), mode);
    }
    assert.deepEqual([now, saved], [mine, null]);
  }
});

test("a value changed by hand during a mode stays, the others go back", () => {
  const { next, saved } = switchMode("blocked", mine, null);
  const noPhone = { ...next, mobileEnabled: false };
  assert.equal(modeOf(noPhone, saved), "blocked");
  assert.deepEqual(switchMode("all", noPhone, saved).next, { ...mine, mobileEnabled: false });

  const oneLevel = { ...next, defaultLevel: "input-only" };
  assert.equal(modeOf(oneLevel, saved), "all");
  assert.deepEqual(leaveMode(oneLevel, saved!), { ...mine, defaultLevel: "input-only" });
});

test("a channel switched on by hand while off does not bring the others back", () => {
  const { next, saved } = switchMode("off", mine, null);
  const phoneOnly = { ...next, mobileEnabled: true };
  assert.equal(modeOf(phoneOnly, saved), "all");
  assert.deepEqual(leaveMode(phoneOnly, saved!), { ...mine, desktopEnabled: false });
});

test("channels switched off by hand come back on", () => {
  const off = { ...mine, mobileEnabled: false, desktopEnabled: false };
  assert.equal(modeOf(off, null), "off");
  assert.deepEqual(switchMode("all", off, null).next, { ...mine, webEnabled: true });
});

test("a thread's own level is respected and nothing is sent twice", () => {
  const level = (own: string, cap?: string) => ({ own, ancestorCap: cap === undefined ? null : { level: cap } });
  assert.equal(isOurs("question", undefined), true);
  assert.equal(isOurs("form", level("inherit", "muted")), false);
  assert.equal(isOurs("form", level("muted")), false);
  assert.equal(isOurs("question", level("input-only")), false);
  assert.equal(isOurs("form", level("input-only")), true);
  assert.equal(isOurs("form", level("all")), false);
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

function watched(t: import("node:test").TestContext, verdict: () => Verdict | Promise<Verdict> = () => "done") {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const checks: Wait[] = [];
  let kept: Record<string, Wait> = {};
  const watch = createNotifyWatch({
    check: async (_id, { since, form }) => (checks.push({ since, form }), verdict()),
    onError: () => undefined,
    save: (waits) => (kept = waits),
  });
  const pass = async (ms: number) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  return { watch, checks, pass, kept: () => kept };
}

test("an agent that carries on after its question puts the check off", async (t) => {
  const { watch, checks, pass } = watched(t);
  watch.start("a", false);
  await pass(QUIET_MS - 1);
  watch.stir("a");
  await pass(QUIET_MS - 1);
  assert.equal(checks.length, 0);
  await pass(1);
  assert.equal(checks.length, 1);
  watch.stir("a");
  await pass(QUIET_MS);
  assert.equal(checks.length, 1);
});

test("endless events cannot hide a question", async (t) => {
  const { watch, checks, pass } = watched(t);
  watch.start("a", false);
  for (let ms = 0; ms < PATIENCE_MS + QUIET_MS; ms += 10_000) {
    watch.stir("a");
    await pass(10_000);
  }
  assert.equal(checks.length, 1);
});

test("an event while the notification is being sent does not send it again", async (t) => {
  let sent = (_verdict: Verdict) => {};
  const { watch, checks, pass } = watched(t, () => new Promise<Verdict>((resolve) => (sent = resolve)));
  watch.start("a", false);
  await pass(QUIET_MS);
  watch.stir("a");
  await pass(QUIET_MS);
  sent("done");
  await flush();
  await pass(QUIET_MS);
  assert.equal(checks.length, 1);
});

test("a busy thread is looked at again, and a turn without a form clears the form", async (t) => {
  const verdicts: Verdict[] = ["busy", "done"];
  const { watch, checks, pass } = watched(t, () => verdicts.shift()!);
  watch.start("a", true);
  await pass(QUIET_MS);
  watch.noForm("a");
  await pass(QUIET_MS);
  await pass(QUIET_MS);
  assert.deepEqual(checks.map(({ form }) => form), [true, false]);
});

test("a failed check is tried again, but not for ever", async (t) => {
  const { watch, checks, pass, kept } = watched(t, () => Promise.reject(new Error("sender stopped")));
  watch.start("a", false);
  for (let round = 0; round < 10; round++) await pass(QUIET_MS);
  assert.equal(checks.length, 5);
  assert.deepEqual(kept(), {});
});

test("a restart goes on with what was waited for", async (t) => {
  const { watch, checks, pass, kept } = watched(t);
  watch.start("a", true);
  const before = kept();
  watch.dispose();
  watch.restore(before);
  await pass(QUIET_MS);
  assert.deepEqual(checks, [before.a]);
  assert.deepEqual(kept(), {});
});
