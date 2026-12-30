// The whole way from the click to the end, against a made-up TV that speaks Cast over a plain socket.
import assert from "node:assert/strict";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, test } from "node:test";
import type { MediaFile } from "../media.ts";
import { createCasting, type CastParts, type CastState } from "./session.ts";
import { shareFile } from "./share.ts";
import { createTv, type TvLink } from "./tv.ts";
import { createReader, encode } from "./wire.ts";

type Fields = Record<string, unknown>;
const APP = "CC1AD845";
let folder: string;
let file: MediaFile;
const open: Array<() => unknown> = [];

before(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "reply-cast-"));
  const place = path.join(folder, "demo.mp4");
  await writeFile(place, "0123456789");
  file = { path: place, name: "demo.mp4", type: "video/mp4", size: 10 };
});
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});
after(() => rm(folder, { recursive: true, force: true }));

/** `refuse` says how the TV treats the next files: reads and refuses, refuses unread, or fails after it took one. */
async function fakeTv(refuse: Array<"refuse" | "unread" | "break"> = []) {
  const seen: string[] = [];
  const loads: Array<{ url: string; type: string; time: number }> = [];
  let say: (namespace: string, data: Fields) => void = () => undefined;
  let session = 0;
  let media = 0;
  const running = () => (session === 0 ? [] : [{ appId: APP, sessionId: `s${session}`, transportId: `t${session}` }]);
  const status = (requestId: unknown, more: Fields) =>
    say("media", { type: "MEDIA_STATUS", requestId, status: [{ mediaSessionId: media, currentTime: 0, ...more }] });
  const server = net.createServer((socket) => {
    socket.on("error", () => undefined);
    say = (namespace, data) => {
      const from = namespace === "media" ? `t${session}` : "receiver-0";
      const prefix = namespace === "heartbeat" ? "urn:x-cast:com.google.cast.tp." : "urn:x-cast:com.google.cast.";
      if (socket.writable) socket.write(encode({ from, to: "*", namespace: prefix + namespace, data }));
    };
    socket.on("data", createReader(async ({ data }) => {
      seen.push(String(data.type));
      const { requestId } = data;
      if (data.type === "LAUNCH") {
        session += 1;
        say("receiver", { type: "RECEIVER_STATUS", requestId, status: { applications: running() } });
      }
      if (data.type === "STOP") {
        session = 0;
        say("receiver", { type: "RECEIVER_STATUS", requestId, status: {} });
      }
      if (data.type === "LOAD") {
        const asked = data.media as Fields;
        loads.push({ url: String(asked.contentId), type: String(asked.contentType), time: Number(data.currentTime) });
        const next = refuse.shift();
        if (next !== "unread") await fetch(loads.at(-1)!.url).then((answer) => answer.text(), () => undefined);
        if (next === "refuse" || next === "unread") return say("media", { type: "LOAD_FAILED", requestId });
        media += 1;
        status(requestId, { playerState: "IDLE" });
        if (next === "break") return status(0, { playerState: "IDLE", idleReason: "ERROR" });
        status(0, { playerState: "PLAYING", currentTime: data.currentTime, media: { duration: 60 } });
      }
      if (data.type === "PAUSE") status(requestId, { playerState: "PAUSED", currentTime: 7 });
      if (data.type === "PLAY") status(requestId, { playerState: "PLAYING", currentTime: 7 });
      if (data.type === "SEEK") status(requestId, { playerState: "PLAYING", currentTime: data.currentTime });
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  open.push(() => new Promise((resolve) => server.close(resolve)));
  /** The player leaves by itself, as an idle one does. */
  const leave = () => {
    session = 0;
    say("receiver", { type: "RECEIVER_STATUS", requestId: 0, status: {} });
  };
  return { port: (server.address() as AddressInfo).port, seen, loads, status, leave, say: (namespace: string, data: Fields) => say(namespace, data) };
}

function casting(port: number, change: Partial<CastParts> = {}) {
  const states: Array<CastState | null> = [];
  const waiting = new Set<() => void>();
  const links: TvLink[] = [];
  const target = { id: "tv", name: "Гостиная", model: "Demo TV", host: "127.0.0.1", port };
  const session = createCasting({
    findFile: async (_report, src) => (src === "demo.mp4" ? file : null),
    findTargets: async () => [target],
    connect: async (to, on) => {
      const link = net.connect(to.port, to.host);
      links.push(link);
      await new Promise((resolve, reject) => link.once("connect", resolve).once("error", reject));
      return createTv(link, on);
    },
    share: shareFile,
    convert: async () => { throw new Error("no ffmpeg"); },
    changed: (state) => {
      states.push(state);
      waiting.forEach((check) => check());
    },
    warn: () => undefined,
    ...change,
  });
  open.push(() => session.dispose());
  /** Waits until the last state passes, however many come before it. */
  const until = (test: (state: CastState | null) => boolean) => new Promise<CastState | null>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`stuck at ${JSON.stringify(states.at(-1))}`)), 3000);
    const check = () => {
      if (states.length === 0 || !test(states.at(-1)!)) return;
      clearTimeout(timer);
      waiting.delete(check);
      resolve(states.at(-1)!);
    };
    waiting.add(check);
    check();
  });
  const phase = (name: CastState["phase"]) => until((state) => state?.phase === name);
  return { session, states, until, phase, links };
}

const start = { report: "/r.html", src: "demo.mp4", device: "tv", time: 12 };
const gone = (url: string) => fetch(url).then(() => false, () => true);

test("a video goes to the TV from the reader's place, and can be paused, moved and stopped", async () => {
  const tv = await fakeTv();
  const { session, phase, until } = casting(tv.port);
  await session.start(start);
  const playing = await phase("playing");
  assert.deepEqual([playing?.device, playing?.time, playing?.duration], ["Гостиная", 12, 60]);
  const [load] = tv.loads;
  assert.deepEqual([load?.type, load?.time], ["video/mp4", 12]);
  assert.equal(await (await fetch(load!.url)).text(), "0123456789");

  session.control({ action: "pause" });
  assert.equal((await phase("paused"))?.time, 7);
  session.control({ action: "seek", time: 30 });
  await until((state) => state?.phase === "playing" && state.time === 30);
  session.control({ action: "stop" });
  await until((state) => state === null);
  assert.equal(session.current(), null);
  await session.dispose();
  assert.ok(tv.seen.includes("STOP"));
  assert.ok(await gone(load!.url), "the file is no longer given out");
});

test("the end of the video closes the player and the address of the file", async () => {
  const tv = await fakeTv();
  const { session, phase, until } = casting(tv.port);
  await session.start(start);
  await phase("playing");
  tv.status(0, { playerState: "IDLE", idleReason: "FINISHED" });
  await until((state) => state === null);
  await session.dispose();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(tv.seen.includes("STOP") && (await gone(tv.loads[0]!.url)));
});

for (const way of ["refuse", "break"] as const) {
  test(`a file the TV does not play (${way}) is converted once and played from the same place`, async () => {
    const tv = await fakeTv([way]);
    let removed = 0;
    const copy = path.join(folder, `copy-${way}.mp4`);
    await writeFile(copy, "copy");
    const { session, phase, states } = casting(tv.port, {
      convert: async () => ({ file: { ...file, path: copy, size: 4 }, remove: async () => { removed += 1; await rm(copy); } }),
    });
    await session.start(start);
    await phase("playing");
    assert.ok(states.some((state) => state?.phase === "converting"));
    assert.equal(tv.loads.length, 2);
    assert.equal(tv.loads[1]?.time, 12);
    assert.equal(await (await fetch(tv.loads[1]!.url)).text(), "copy");
    await session.dispose();
    assert.equal(removed, 1);
    await assert.rejects(access(copy));
  });
}

test("a file the TV refuses twice, or one that cannot be converted, is an error the reader can hide", async () => {
  const twice = await fakeTv(["refuse", "refuse"]);
  const first = casting(twice.port, { convert: async () => ({ file, remove: async () => undefined }) });
  await first.session.start(start);
  assert.equal((await first.phase("failed"))?.error, "unplayable");
  assert.equal(first.session.control({ action: "stop" }), null);
  assert.equal(first.session.current(), null);

  const once = casting((await fakeTv(["refuse"])).port);
  await once.session.start(start);
  assert.equal((await once.phase("failed"))?.error, "unplayable");
});

test("a file the TV never came for points at the firewall", async () => {
  const { session, phase } = casting((await fakeTv(["unread", "unread"])).port, { convert: async () => ({ file, remove: async () => undefined }) });
  await session.start(start);
  assert.equal((await phase("failed"))?.error, "blocked");
});

test("a video that breaks later goes on from the place it broke at", async () => {
  const tv = await fakeTv();
  const { session, phase, until } = casting(tv.port, { convert: async () => ({ file, remove: async () => undefined }) });
  await session.start(start);
  await phase("playing");
  await new Promise((resolve) => setTimeout(resolve, 120));
  tv.status(0, { playerState: "IDLE", idleReason: "ERROR" });
  await phase("converting");
  await until((state) => state?.phase === "playing");
  assert.ok(tv.loads[1]!.time > 12.1, String(tv.loads[1]!.time));
});

test("a player that closed during a long conversion is opened again", async () => {
  const tv = await fakeTv(["refuse"]);
  const { session, phase } = casting(tv.port, {
    convert: async () => {
      tv.leave();
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { file, remove: async () => undefined };
    },
  });
  await session.start(start);
  await phase("playing");
  assert.equal(tv.seen.filter((type) => type === "LAUNCH").length, 2);
});

test("a video someone else put into the same player stays there", async () => {
  const tv = await fakeTv();
  const { session, phase, until } = casting(tv.port);
  await session.start(start);
  await phase("playing");
  tv.status(0, { playerState: "IDLE", idleReason: "INTERRUPTED" });
  await until((state) => state === null);
  await session.dispose();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(!tv.seen.includes("STOP"));
  assert.ok(await gone(tv.loads[0]!.url));
});

test("an unloading plugin clears the remote on every page and the TV", async () => {
  const tv = await fakeTv();
  const { session, phase, states } = casting(tv.port);
  await session.start(start);
  await phase("playing");
  await session.dispose();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(states.at(-1), null);
  assert.ok(tv.seen.includes("STOP"));
});

test("a missing file, a missing device and a silent one have their own errors", async () => {
  const { port } = await fakeTv();
  const noFile = casting(port);
  await noFile.session.start({ ...start, src: "none.mp4" });
  assert.equal((await noFile.phase("failed"))?.error, "no-file");
  const noDevice = casting(port);
  await noDevice.session.start({ ...start, device: "gone" });
  assert.equal((await noDevice.phase("failed"))?.error, "no-device");
  const silent = casting(port, { connect: async () => { throw new Error("timeout"); } });
  await silent.session.start(start);
  assert.equal((await silent.phase("failed"))?.error, "unreachable");
});

test("the remote control of the TV and a lost connection end the show quietly", async () => {
  for (const way of ["remote", "lost"]) {
    const tv = await fakeTv();
    const { session, phase, until, links } = casting(tv.port);
    await session.start(start);
    await phase("playing");
    if (way === "remote") tv.say("receiver", { type: "RECEIVER_STATUS", requestId: 0, status: { applications: [{ appId: "OTHER", sessionId: "x" }] } });
    else links[0]!.destroy();
    await until((state) => state === null);
    await session.dispose();
    assert.ok(await gone(tv.loads[0]!.url));
  }
});

test("a second video waits until the first has left the TV", async () => {
  const tv = await fakeTv();
  const { session, phase, until } = casting(tv.port);
  await session.start(start);
  await phase("playing");
  await session.start({ ...start, time: 40 });
  await until((state) => state?.phase === "playing" && state.time === 40);
  assert.deepEqual(tv.seen.filter((type) => ["LAUNCH", "STOP", "LOAD"].includes(type)), ["LAUNCH", "LOAD", "STOP", "LAUNCH", "LOAD"]);
});

test("a show cancelled while the player starts leaves nothing on the TV", async () => {
  const tv = await fakeTv();
  const { session, until } = casting(tv.port);
  await session.start(start);
  while (!tv.seen.includes("CONNECT")) await new Promise((resolve) => setTimeout(resolve, 1));
  session.control({ action: "stop" });
  await until((state) => state === null);
  await session.dispose();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const calls = tv.seen.filter((type) => type === "LAUNCH" || type === "STOP");
  assert.ok(calls.length % 2 === 0, calls.join());
});

test("only the TV itself gets the file, only at its address", async () => {
  const share = await shareFile(file, { host: "127.0.0.1", only: "192.168.0.20" });
  open.push(share.close);
  assert.equal((await fetch(share.url)).status, 404);
  const own = await shareFile(file, { host: "127.0.0.1", only: "127.0.0.1" });
  open.push(own.close);
  assert.equal((await fetch(new URL("/", own.url))).status, 404);
  assert.equal((await fetch(own.url, { method: "POST" })).status, 404);
  const part = await fetch(own.url, { headers: { range: "bytes=3-5" } });
  assert.deepEqual([part.status, await part.text()], [206, "345"]);
  const head = await new Promise<http.IncomingMessage>((resolve) => http.request(own.url, { method: "HEAD" }, resolve).end());
  assert.equal(head.headers["content-length"], "10");
});
