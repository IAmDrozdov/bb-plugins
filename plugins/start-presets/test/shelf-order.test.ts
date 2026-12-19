import assert from "node:assert/strict";
import { test } from "node:test";
import { arrangeSections, isArranged } from "../shelf-order.ts";

test("puts shelved projects after the last active one and keeps both orders", () => {
  const shelved = new Set(["b", "d"]);
  assert.equal(isArranged(["a", "b", "c", "d"], shelved), false);
  assert.equal(isArranged(["a", "c", "b", "d"], shelved), true);
  assert.deepEqual(
    arrangeSections(["pinned", "project:a", "project:b", "project:c", "project:d", "threads"], ["a", "b", "c", "d"], shelved),
    ["pinned", "project:a", "project:c", "project:b", "project:d", "threads"],
  );
});

test("expands the default order and adds projects bb has not listed yet", () => {
  assert.deepEqual(arrangeSections(["pinned", "projects", "threads"], ["a", "b"], new Set(["a"])), ["pinned", "project:b", "project:a", "threads"]);
  assert.deepEqual(arrangeSections(["pinned", "project:a", "threads"], ["a", "new"], new Set(["a"])), ["pinned", "project:new", "project:a", "threads"]);
});

test("keeps the place of the list when every project is shelved", () => {
  assert.deepEqual(arrangeSections(["pinned", "project:a", "threads"], ["a"], new Set(["a"])), ["pinned", "project:a", "threads"]);
});
