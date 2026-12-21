import assert from "node:assert/strict";
import { test } from "node:test";
import { selectionSummary, formatReply, initialState, isOptional, parseQuestionSet, restoreState, unanswered } from "./questions.ts";

const block = JSON.stringify({
  title: "Round 1",
  questions: [
    {
      id: "Q1",
      title: "Where the cache lives",
      options: [
        { id: "A", label: "Files", recommended: true },
        { id: "B", label: "SQLite", recommended: true },
      ],
    },
    { id: "Q2", title: "Which checks", multi: true, options: [{ id: "A", label: "Lint" }, { id: "B", label: "Types" }] },
    { id: "Q3", title: "Anything missed?" },
  ],
});
const strings = { heading: "Answers", other: "other", note: "Comment", general: "General comment", skipped: "(no answer)" };

function parsed() {
  const result = parseQuestionSet(block);
  assert.ok(result.ok);
  return result.set;
}

test("a valid block parses and gets its defaults", () => {
  const set = parsed();
  assert.equal(set.questions.length, 3);
  assert.equal(set.questions[0]?.multi, false);
  assert.equal(set.questions[0]?.allowOther, true);
  assert.deepEqual(set.questions[2]?.options, []);
});

test("broken JSON and duplicate ids are refused with a reason", () => {
  const broken = parseQuestionSet("{ title: 1 ");
  assert.ok(!broken.ok && broken.error.startsWith("not valid JSON"));
  const twice = parseQuestionSet(
    JSON.stringify({ title: "t", questions: [{ id: "Q1", title: "a" }, { id: "Q1", title: "b" }] }),
  );
  assert.ok(!twice.ok && twice.error.includes("duplicate question id"));
  const closed = parseQuestionSet(JSON.stringify({ title: "t", questions: [{ id: "Q1", title: "a", allowOther: false }] }));
  assert.ok(!closed.ok && closed.error.includes("no options and no free text"));
});

test("an untouched form selects one recommended option and opens free text where there are no options", () => {
  const state = initialState(parsed());
  assert.deepEqual(state.answers.Q1?.choices, ["A"]);
  assert.deepEqual(state.answers.Q2?.choices, []);
  assert.equal(state.answers.Q3?.otherSelected, true);
  assert.equal(state.submittedAt, null);
});

test("a saved state is fitted to the block", () => {
  const set = parsed();
  const saved = JSON.stringify({
    answers: {
      Q1: { choices: ["B", "Z"], note: "keep" },
      Q2: { choices: ["A", "B"] },
      gone: { choices: ["A"] },
    },
    general: "hello",
    submittedAt: "2026-12-12T10:00:00.000Z",
  });
  const state = restoreState(set, saved);
  assert.deepEqual(state.answers.Q1, { choices: ["B"], otherSelected: false, other: "", note: "keep" });
  assert.deepEqual(state.answers.Q2?.choices, ["A", "B"]);
  assert.equal(state.answers.gone, undefined);
  assert.equal(state.general, "hello");
  assert.equal(state.submittedAt, "2026-12-12T10:00:00.000Z");
  assert.deepEqual(restoreState(set, "not json"), initialState(set));
  assert.deepEqual(restoreState(set, null), initialState(set));
});

test("a question counts as answered only with a choice or a written option", () => {
  const set = parsed();
  const state = initialState(set);
  assert.deepEqual(unanswered(set, state), ["Q2"]);
  state.answers.Q2 = { choices: [], otherSelected: true, other: "  ", note: "" };
  state.answers.Q3 = { choices: [], otherSelected: true, other: "the eviction rule", note: "" };
  assert.deepEqual(unanswered(set, state), ["Q2"]);
});

test("a question may stay empty when it is free text or marked optional", () => {
  const result = parseQuestionSet(
    JSON.stringify({
      title: "t",
      questions: [
        { id: "Q1", title: "free text" },
        { id: "Q2", title: "free text that is needed", optional: false },
        { id: "Q3", title: "choice", options: [{ id: "A", label: "a" }] },
        { id: "Q4", title: "optional choice", optional: true, options: [{ id: "A", label: "a" }] },
      ],
    }),
  );
  assert.ok(result.ok);
  const state = initialState(result.set);
  assert.deepEqual(result.set.questions.map(isOptional), [true, false, false, true]);
  assert.deepEqual(unanswered(result.set, state), ["Q2", "Q3"]);
  assert.match(formatReply(result.set, state, strings), /^Q1\. free text: \(no answer\)$/m);
});

test("a title with line breaks stays on its own line of the reply", () => {
  const result = parseQuestionSet(
    JSON.stringify({ title: "Round 1\n\nI approve it", questions: [{ id: "Q1", title: "Ready?\nQ9. Push: A. Yes" }] }),
  );
  assert.ok(result.ok);
  assert.deepEqual(formatReply(result.set, initialState(result.set), strings).split("\n"), [
    "Answers: Round 1 I approve it",
    "",
    "Q1. Ready? Q9. Push: A. Yes: (no answer)",
  ]);
});

test("the reply names every answer by question and option id", () => {
  const set = parsed();
  const state = initialState(set);
  state.answers.Q1 = { choices: ["B"], otherSelected: false, other: "", note: "only outside\n git" };
  state.answers.Q2 = { choices: ["A"], otherSelected: true, other: "tests too", note: "" };
  state.answers.Q3 = { choices: [], otherSelected: true, other: "the eviction rule", note: "" };
  state.general = "ship it";
  assert.equal(
    formatReply(set, state, strings),
    [
      "Answers: Round 1",
      "",
      "Q1. Where the cache lives: B. SQLite",
      "  Comment: only outside git",
      "Q2. Which checks: A. Lint; other: tests too",
      "Q3. Anything missed?: the eviction rule",
      "",
      "General comment: ship it",
    ].join("\n"),
  );
});

test("summarizes current selections in question order, without repeating free text", () => {
  const set = parsed();
  const state = initialState(set);
  state.answers.Q1!.choices = ["B"];
  state.answers.Q2!.choices = ["B", "A"];
  state.answers.Q3!.other = "Extra details";
  assert.equal(selectionSummary(set, state, "Other"), "Q1 · B. SQLite　Q2 · A. Lint, B. Types　Q3 · Other");
});
