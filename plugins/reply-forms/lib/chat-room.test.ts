import assert from "node:assert/strict";
import { test } from "node:test";
import { atRest, roomBeside } from "./chat-room.ts";

test("a document fits between the header and the composer with its toolbar and the buttons under it", () => {
  assert.equal(roomBeside(897, 203), 600);
});

test("a low window still shows a usable document", () => {
  assert.equal(roomBeside(372, 203), 360);
});

test("a composer that grows while the user types counts at its lowest", () => {
  const start = atRest(null, { width: 1192, height: 203 });
  assert.deepEqual(atRest(start, { width: 1192, height: 315 }), start);
  assert.deepEqual(atRest(start, { width: 1192, height: 170 }), { width: 1192, height: 170 });
});

test("another chat width measures the composer anew", () => {
  assert.deepEqual(atRest({ width: 1192, height: 203 }, { width: 390, height: 230 }), { width: 390, height: 230 });
});
