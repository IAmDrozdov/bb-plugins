import assert from "node:assert/strict";
import { test } from "node:test";
import { hasQuestions } from "../questions.ts";

const form = '```questions\n{ "title": "T" }\n```';

test("finds a form among the text and other code blocks", () => {
  assert.equal(hasQuestions(form), true);
  assert.equal(hasQuestions(`Done.\n\n\`\`\`sh\nls\n\`\`\`\n\n${form}\nBye`), true);
});

test("a reply without a form, or with a quoted one, asks nothing", () => {
  assert.equal(hasQuestions("No questions left.\n```ts\nquestions\n```"), false);
  assert.equal(hasQuestions(`\`\`\`\`md\n${form}\n\`\`\`\``), false);
});
