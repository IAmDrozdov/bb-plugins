import assert from "node:assert/strict";
import { test } from "node:test";
import { question, readAnswer } from "./find.ts";

const label = (value: string) => Buffer.concat([Buffer.from([Buffer.byteLength(value)]), Buffer.from(value)]);
const name = (...parts: string[]) => Buffer.concat([...parts.map(label), Buffer.from([0])]);
/** A pointer to a name written earlier in the packet. */
const at = (offset: number) => Buffer.from([0xc0 | (offset >> 8), offset & 255]);

function record(owner: Buffer, type: number, data: Buffer): Buffer {
  const head = Buffer.alloc(10);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(1, 2);
  head.writeUInt32BE(120, 4);
  head.writeUInt16BE(data.length, 8);
  return Buffer.concat([owner, head, data]);
}

function answer({ ca = "5", address = true } = {}): Buffer {
  const header = Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, address ? 3 : 2]);
  const service = name("_googlecast", "_tcp", "local");
  const pointer = record(service, 12, Buffer.concat([label("Living-1"), at(12)]));
  // The instance name starts after the first record's owner and its ten fixed bytes.
  const instance = at(12 + service.length + 10);
  const port = Buffer.from([0, 0, 0, 0, 8009 >> 8, 8009 & 255]);
  const parts = [
    record(instance, 33, Buffer.concat([port, name("tv-1", "local")])),
    record(instance, 16, Buffer.concat(["id=abc", "fn=Гостиная", "md=Demo TV", `ca=${ca}`].map(label))),
  ];
  if (address) parts.push(record(name("tv-1", "local"), 1, Buffer.from([192, 168, 0, 20])));
  return Buffer.concat([header, pointer, ...parts]);
}

test("a device is read from an answer with shortened names", () => {
  assert.deepEqual(readAnswer(answer(), "192.168.0.99"), [
    { id: "abc", name: "Гостиная", model: "Demo TV", host: "192.168.0.20", port: 8009 },
  ]);
});

test("the sender's address stands in for a missing one", () => {
  assert.equal(readAnswer(answer({ address: false }), "192.168.0.99")[0]?.host, "192.168.0.99");
});

test("a speaker is not a TV", () => {
  assert.deepEqual(readAnswer(answer({ ca: "4" }), "192.168.0.99"), []);
});

test("a cut, looped or foreign packet gives nothing", () => {
  const whole = answer();
  for (let length = 0; length < whole.length - 1; length += 1) assert.deepEqual(readAnswer(whole.subarray(0, length), "x"), [], String(length));
  const loop = Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0xc0, 12, 0, 12, 0, 1, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(readAnswer(loop, "x"), []);
  assert.deepEqual(readAnswer(question(), "x"), []);
});
