import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCommand } from "../draft.ts";

const draft = (text: string, mentions: { from: number; to: number }[] = []) => ({ text, mentions });

test("puts the command before typed text and shifts mentions", () => {
  assert.deepEqual(applyCommand(draft("fix @a", [{ from: 4, to: 6 }]), "/build", ""), {
    text: "/build fix @a",
    mentions: [{ from: 11, to: 13 }],
  });
});

test("swaps the command and keeps its arguments", () => {
  assert.equal(applyCommand(draft("/build TASK-1"), "/review-task", "/build").text, "/review-task TASK-1");
});

test("swaps one continued task for another", () => {
  const last = "/build TASK-1";
  assert.equal(applyCommand(draft(`${last} `), "/build TASK-2", last).text, "/build TASK-2 ");
  assert.equal(applyCommand(draft("/build TASK-12"), "/review-task", last).text, "/review-task TASK-12");
});

test("an empty command removes the old one; a path is not a command", () => {
  assert.equal(applyCommand(draft("/plan hello"), "", "/plan").text, "hello");
  assert.equal(applyCommand(draft("/Users/a/b.md"), "/plan", "").text, "/plan /Users/a/b.md");
});
