import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCommand } from "../draft.ts";

const draft = (text: string, mentions: { from: number; to: number }[] = []) => ({ text, mentions });

test("puts the command before typed text and shifts mentions", () => {
  assert.deepEqual(applyCommand(draft("fix @a", [{ from: 4, to: 6 }]), "/solve-task", ""), {
    text: "/solve-task fix @a",
    mentions: [{ from: 16, to: 18 }],
  });
});

test("swaps the command and keeps its arguments", () => {
  assert.equal(applyCommand(draft("/solve-task TASK-1"), "/review-task", "/solve-task").text, "/review-task TASK-1");
});

test("swaps one continued task for another", () => {
  const last = "/solve-task TASK-1";
  assert.equal(applyCommand(draft(`${last} `), "/solve-task TASK-2", last).text, "/solve-task TASK-2 ");
  assert.equal(applyCommand(draft("/solve-task TASK-12"), "/review-task", last).text, "/review-task TASK-12");
});

test("an empty command removes the old one; a path is not a command", () => {
  assert.equal(applyCommand(draft("/plan hello"), "", "/plan").text, "hello");
  assert.equal(applyCommand(draft("/Users/a/b.md"), "/plan", "").text, "/plan /Users/a/b.md");
});
