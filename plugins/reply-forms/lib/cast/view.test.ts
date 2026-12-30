import assert from "node:assert/strict";
import { test } from "node:test";
import { boxInWindow, clock, placeMenu, timeNow } from "./view.ts";

test("time reads as minutes, and as hours from one on", () => {
  assert.deepEqual([0, 9.9, 75, 3600, 3675, -4].map(clock), ["0:00", "0:09", "1:15", "1:00:00", "1:01:15", "0:00"]);
});

test("seconds pass only while the TV plays, and never past the end", () => {
  const state = { phase: "playing", time: 10, duration: 60 };
  assert.equal(timeNow(state, 5000), 15);
  assert.equal(timeNow({ ...state, phase: "paused" }, 5000), 10);
  assert.equal(timeNow(state, 500_000), 60);
  assert.equal(timeNow({ ...state, duration: null }, 500_000), 510);
});

test("the list opens under the button, or over it near the bottom, and stays in the window", () => {
  const window = { width: 1000, height: 800 };
  assert.deepEqual(placeMenu({ left: 700, top: 100, right: 736, bottom: 136 }, window), { right: 264, top: 142, bottom: "auto" });
  assert.deepEqual(placeMenu({ left: 700, top: 700, right: 736, bottom: 736 }, window), { right: 264, bottom: 106, top: "auto" });
  assert.equal(placeMenu({ left: 10, top: 100, right: 46, bottom: 136 }, { width: 390, height: 800 }).right, 118);
  // From a button in the left corner the list goes to the right: 100 + 264 + 636 = 1000.
  assert.equal(placeMenu({ left: 100, top: 100, right: 136, bottom: 136 }, { width: 1000, height: 800 }, "left").right, 636);
});

test("only a real box from the page is taken", () => {
  assert.deepEqual(boxInWindow({ left: 1, top: 2, right: 3, bottom: 4 }, { left: 10, top: 20 }), { left: 11, top: 22, right: 13, bottom: 24 });
  for (const raw of [null, "box", {}, { left: 1, top: 2, right: 3 }, { left: 1, top: 2, right: 3, bottom: Number.NaN }]) {
    assert.equal(boxInWindow(raw, { left: 0, top: 0 }), null);
  }
});
