// The Cast wire format: a 4-byte length, then a protobuf CastMessage whose payload is JSON text.
const MAX_MESSAGE = 1024 * 1024;

export type CastMessage = { from: string; to: string; namespace: string; data: Record<string, unknown> };

function varint(value: number): Buffer {
  const bytes: number[] = [];
  let rest = value;
  while (rest > 127) {
    bytes.push((rest & 127) | 128);
    rest >>>= 7;
  }
  return Buffer.from([...bytes, rest]);
}

function text(field: number, value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  return Buffer.concat([varint((field << 3) | 2), varint(bytes.length), bytes]);
}

export function encode({ from, to, namespace, data }: CastMessage): Buffer {
  // Field 1 is the protocol version and field 5 the payload type; both are 0.
  const body = Buffer.concat([
    Buffer.from([0x08, 0]), text(2, from), text(3, to), text(4, namespace), Buffer.from([0x28, 0]), text(6, JSON.stringify(data)),
  ]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
}

/** Null for a message without a JSON object inside: binary ones belong to services this sender does not use. */
function decode(body: Buffer): CastMessage | null {
  let at = 0;
  const number = () => {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      if (at >= body.length) throw new Error("A Cast message ends too early.");
      const byte = body[at++]!;
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new Error("A Cast message holds a number that is too long.");
  };
  const texts = new Map<number, string>();
  while (at < body.length) {
    const key = number();
    if ((key & 7) === 0) number();
    else if ((key & 7) === 2) {
      const end = number() + at;
      if (end > body.length) throw new Error("A Cast message ends too early.");
      texts.set(key >>> 3, body.toString("utf8", at, end));
      at = end;
    } else throw new Error("A Cast message has a field of an unknown kind.");
  }
  let data: unknown;
  try {
    data = JSON.parse(texts.get(6) ?? "");
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  return { from: texts.get(2) ?? "", to: texts.get(3) ?? "", namespace: texts.get(4) ?? "", data: data as Record<string, unknown> };
}

/** Takes the bytes as they come and calls back once per whole message. Throws on bytes that are not Cast. */
export function createReader(onMessage: (message: CastMessage) => void): (chunk: Buffer) => void {
  let rest: Buffer = Buffer.alloc(0);
  return (chunk) => {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    while (rest.length >= 4) {
      const length = rest.readUInt32BE(0);
      if (length > MAX_MESSAGE) throw new Error("A Cast message is too long.");
      if (rest.length < 4 + length) return;
      const message = decode(rest.subarray(4, 4 + length));
      rest = rest.subarray(4 + length);
      if (message !== null) onMessage(message);
    }
  };
}
