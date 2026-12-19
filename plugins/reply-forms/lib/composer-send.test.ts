import assert from "node:assert/strict";
import { test } from "node:test";
import { sendThroughComposer, type SendComposer } from "./composer-send.ts";

/** A composer that, like bb's, learns about a new draft only when it renders, `renderMs` after the change. */
function fakeComposer({ typed = "", renderMs = 40, block = null as string | null } = {}) {
  const sent: string[] = [];
  const make = (text: string) => ({ text, mentions: [], attachments: [] });
  let draft = make(typed);
  let blocked: string | null = block ?? (typed === "" ? "Type a message first." : null);
  const composer = {
    get isEmpty() {
      return draft.text === "";
    },
    get isSubmittingBlocked() {
      return blocked !== null;
    },
    get draft() {
      return draft;
    },
    replace(next: { text: string }) {
      draft = make(next.text);
      setTimeout(() => {
        blocked = block ?? (draft.text === "" ? "Type a message first." : null);
      }, renderMs);
    },
    async submit() {
      if (blocked !== null) throw new Error(blocked);
      sent.push(draft.text);
      draft = make("");
    },
  };
  return { composer: composer as unknown as SendComposer, sent, text: () => draft.text };
}

test("the first press sends from an empty composer and leaves it empty", async () => {
  const { composer, sent, text } = fakeComposer();
  await sendThroughComposer(composer, "Q1: A");
  assert.deepEqual(sent, ["Q1: A"]);
  assert.equal(text(), "");
});

test("what the user was typing comes back after the send", async () => {
  const { composer, sent, text } = fakeComposer({ typed: "half a thought" });
  await sendThroughComposer(composer, "Q1: A");
  assert.deepEqual(sent, ["Q1: A"]);
  assert.equal(text(), "half a thought");
});

test("a blocked composer reports bb's reason and does not keep the reply", async () => {
  const { composer, sent, text } = fakeComposer({ block: "Uploading attachments..." });
  await assert.rejects(sendThroughComposer(composer, "Q1: A", 60), /Uploading attachments/);
  assert.deepEqual(sent, []);
  assert.equal(text(), "");
});
