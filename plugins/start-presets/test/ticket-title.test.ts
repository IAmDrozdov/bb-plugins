import assert from "node:assert/strict";
import { test } from "node:test";
import { tagTitle, taskTicket, ticketKeys } from "../ticket-title.ts";

const tag = (title: string, ticket: string | null = null) => tagTitle(title, ticket, "TASK, OPS");

test("moves the ticket of a title to its head", () => {
  assert.equal(tag("TASK-101: fix login"), "[TASK-101] fix login");
  assert.equal(tag("TASK-101 · теория 4"), "[TASK-101] теория 4");
  assert.equal(tag("TASK-101 (v2): draft is lost"), "[TASK-101] (v2): draft is lost");
  assert.equal(tag("Подготовка отчета по TASK-101"), "[TASK-101] Подготовка отчета");
  assert.equal(tag("Fix TASK-101 QA issue"), "[TASK-101] Fix TASK-101 QA issue");
  assert.equal(tag("task-101"), "[TASK-101]");
});

test("takes the task's ticket when the title has none", () => {
  assert.equal(tag("Fix login", "TASK-101"), "[TASK-101] Fix login");
  assert.equal(tag("Fix login"), "Fix login");
});

test("a tagged title and a title with several tickets stay readable", () => {
  assert.equal(tag("[TASK-101] Fix login", "OPS-7"), "[TASK-101] Fix login");
  assert.equal(tag("TASK-101 and OPS-7"), "[TASK-101] TASK-101 and OPS-7");
});

test("only the configured prefixes are tickets", () => {
  assert.deepEqual(ticketKeys("UTF-8, XTASK-1, TASK-12, https://x.test/browse/ops-7", "TASK, OPS"), ["TASK-12", "OPS-7"]);
  assert.equal(tagTitle("TASK-101: fix", taskTicket("TASK-101", ""), ""), "TASK-101: fix");
});

test("a task that names several tickets belongs to the one in its first line", () => {
  assert.equal(taskTicket("/solve-task TASK-101\nblocked by TASK-102", "TASK"), "TASK-101");
  assert.equal(taskTicket("Compare\nTASK-101 and TASK-102", "TASK"), null);
  assert.equal(taskTicket("Fix login", "TASK"), null);
});
