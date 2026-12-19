import assert from "node:assert/strict";
import { test } from "node:test";
import { groupAfterThreads } from "../threads-group.ts";

test("puts Threads where the saved order has it", () => {
  const onScreen = ["project:a", "project:b", "project:c"];
  assert.equal(groupAfterThreads(["pinned", "project:a", "threads", "project:b", "project:c"], onScreen), "project:b");
  assert.equal(groupAfterThreads(["threads", "project:gone", "project:b"], onScreen), "project:b");
});

test("puts Threads last when nothing on screen follows it or the order does not name it", () => {
  assert.equal(groupAfterThreads(["project:a", "project:b", "threads"], ["project:a", "project:b"]), undefined);
  assert.equal(groupAfterThreads(["pinned", "project:a"], ["project:a"]), undefined);
});
