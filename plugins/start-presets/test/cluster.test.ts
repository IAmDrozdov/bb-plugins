import assert from "node:assert/strict";
import { test } from "node:test";
import { clusterOf } from "../cluster.ts";

test("a cluster draws one dot per thread, none overlapping or cut off", () => {
  for (let count = 1; count <= 30; count += 1) {
    const { width, radius, at } = clusterOf(count);
    assert.equal(at.length, count);
    at.forEach(([x, y], index) => {
      assert.ok(x - radius >= -1e-9 && x + radius <= width + 1e-9 && y - radius >= 0 && y + radius <= 14, `${count}: ${x} ${y}`);
      for (const [otherX, otherY] of at.slice(index + 1)) assert.ok(Math.hypot(x - otherX, y - otherY) > radius * 2, `${count} overlaps`);
    });
  }
});
