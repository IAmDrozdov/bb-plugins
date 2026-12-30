// Finds Cast devices with a screen in the local network: one mDNS question, answers for a few seconds.
import dgram from "node:dgram";
import os from "node:os";

const SERVICE = "_googlecast._tcp.local";
const GROUP = "224.0.0.251";
const PORT = 5353;
const A = 1;
const PTR = 12;
const TXT = 16;
const SRV = 33;
/** Bit of the `ca` field: the device can show video. Speakers do not have it. */
const VIDEO_OUT = 1;

export type CastTarget = { id: string; name: string; model: string; host: string; port: number };

export function question(): Buffer {
  const name = SERVICE.split(".").flatMap((part) => [Buffer.from([part.length]), Buffer.from(part)]);
  // One question; the top bit of the class asks for an answer to this socket alone.
  return Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...name, Buffer.from([0, 0, PTR, 0x80, 1])]);
}

/** A name and where the next field starts. Names point at earlier ones, so a loop is cut after 32 jumps. */
function readName(packet: Buffer, from: number): [name: string, next: number] {
  const parts: string[] = [];
  let at = from;
  let next = -1;
  for (let jumps = 0; jumps < 32; ) {
    const length = packet.readUInt8(at);
    if (length === 0) return [parts.join("."), next === -1 ? at + 1 : next];
    if (length >= 0xc0) {
      if (next === -1) next = at + 2;
      at = packet.readUInt16BE(at) & 0x3fff;
      jumps += 1;
      continue;
    }
    parts.push(packet.toString("utf8", at + 1, at + 1 + length));
    at += 1 + length;
  }
  throw new Error("A name in an mDNS answer never ends.");
}

/** The devices one answer describes. `sender` stands in for an address the answer leaves out. */
export function readAnswer(packet: Buffer, sender: string): CastTarget[] {
  const services = new Set<string>();
  const servers = new Map<string, { host: string; port: number }>();
  const texts = new Map<string, Map<string, string>>();
  const addresses = new Map<string, string>();
  try {
    let at = 12;
    for (let i = packet.readUInt16BE(4); i > 0; i -= 1) at = readName(packet, at)[1] + 4;
    for (let i = packet.readUInt16BE(6) + packet.readUInt16BE(8) + packet.readUInt16BE(10); i > 0; i -= 1) {
      const [name, fields] = readName(packet, at);
      const type = packet.readUInt16BE(fields);
      const data = fields + 10;
      const end = data + packet.readUInt16BE(fields + 8);
      if (end > packet.length) return [];
      if (type === PTR && name.toLowerCase() === SERVICE) services.add(readName(packet, data)[0]);
      if (type === SRV) servers.set(name, { port: packet.readUInt16BE(data + 4), host: readName(packet, data + 6)[0] });
      if (type === A && end - data === 4) addresses.set(name, packet.subarray(data, end).join("."));
      if (type === TXT) {
        const fieldsOf = new Map<string, string>();
        for (let p = data; p < end; p += 1 + packet.readUInt8(p)) {
          const pair = packet.toString("utf8", p + 1, p + 1 + packet.readUInt8(p));
          const equals = pair.indexOf("=");
          if (equals > 0) fieldsOf.set(pair.slice(0, equals), pair.slice(equals + 1));
        }
        texts.set(name, fieldsOf);
      }
      at = end;
    }
  } catch {
    return [];
  }
  return [...services].flatMap((service) => {
    const server = servers.get(service);
    const about = texts.get(service);
    if (server === undefined || about === undefined || (Number(about.get("ca") ?? VIDEO_OUT) & VIDEO_OUT) === 0) return [];
    const model = about.get("md") ?? "";
    return [{
      id: about.get("id") || service,
      name: about.get("fn") || model || service,
      model,
      host: addresses.get(server.host) ?? sender,
      port: server.port,
    }];
  });
}

/** Asks on every network of this machine. Ends `settle` ms after the first device, or at `limit`. */
export function findTargets({ limit = 4000, settle = 700 } = {}): Promise<CastTarget[]> {
  return new Promise((resolve) => {
    const found = new Map<string, CastTarget>();
    const sockets: dgram.Socket[] = [];
    const timers: NodeJS.Timeout[] = [];
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      timers.forEach(clearTimeout);
      for (const socket of sockets) {
        try {
          socket.close();
        } catch {
          // Closed by its own error.
        }
      }
      resolve([...found.values()].sort((a, b) => a.name.localeCompare(b.name)));
    };
    timers.push(setTimeout(finish, limit));
    const local = Object.values(os.networkInterfaces()).flat().filter((entry) => entry?.family === "IPv4" && !entry.internal);
    for (const entry of local) {
      const socket = dgram.createSocket("udp4");
      sockets.push(socket);
      // A VPN interface may refuse multicast; the other networks still answer.
      socket.on("error", () => undefined);
      socket.on("message", (packet, from) => {
        const first = found.size === 0;
        for (const target of readAnswer(packet, from.address)) found.set(target.id, target);
        if (first && found.size > 0) timers.push(setTimeout(finish, settle));
      });
      socket.bind(0, entry!.address, () => {
        if (done) return;
        try {
          socket.setMulticastInterface(entry!.address);
        } catch {
          return;
        }
        const ask = () => socket.send(question(), PORT, GROUP, () => undefined);
        ask();
        for (const again of [500, 1500]) timers.push(setTimeout(ask, again));
      });
    }
  });
}
