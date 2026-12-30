import assert from "node:assert/strict";
import { test } from "node:test";
import { createReader, encode, type CastMessage } from "./wire.ts";

const message: CastMessage = { from: "sender-0", to: "receiver-0", namespace: "ns", data: { type: "PING" } };

test("a message has the bytes the protocol asks for", () => {
  assert.equal(
    encode(message).toString("hex"),
    "0000002f" + "0800" + "1208" + Buffer.from("sender-0").toString("hex") + "1a0a" + Buffer.from("receiver-0").toString("hex") +
      "2202" + Buffer.from("ns").toString("hex") + "2800" + "320f" + Buffer.from('{"type":"PING"}').toString("hex"),
  );
});

test("messages come out whole however the bytes are cut", () => {
  const long: CastMessage = { ...message, data: { type: "LOAD", title: "Видео ".repeat(200) } };
  const bytes = Buffer.concat([encode(message), encode(long), encode(message)]);
  for (const size of [1, 3, 7, 1000, bytes.length]) {
    const got: CastMessage[] = [];
    const read = createReader((next) => got.push(next));
    for (let at = 0; at < bytes.length; at += size) read(bytes.subarray(at, at + size));
    assert.deepEqual(got, [message, long, message], `by ${size}`);
  }
});

test("a message without JSON is skipped, bytes of something else are an error", () => {
  const got: CastMessage[] = [];
  const read = createReader((next) => got.push(next));
  read(Buffer.from([0, 0, 0, 4, 0x08, 0, 0x28, 1]));
  assert.deepEqual(got, []);
  assert.throws(() => read(Buffer.from("HTTP/1.1 400 Bad Request")));
  assert.throws(() => createReader(() => undefined)(Buffer.from([0, 0, 0, 2, 0x12, 0x7f])));
});
