// One connection to a Cast device: starts the standard player there, gives it a file and controls it.
import { randomBytes } from "node:crypto";
import type { Duplex } from "node:stream";
import tls from "node:tls";
import { createReader, encode, type CastMessage } from "./wire.ts";

const PLAYER = "CC1AD845"; // Google's Default Media Receiver, on every Cast device
const RECEIVER = "receiver-0";
const NS = {
  connection: "urn:x-cast:com.google.cast.tp.connection",
  heartbeat: "urn:x-cast:com.google.cast.tp.heartbeat",
  receiver: "urn:x-cast:com.google.cast.receiver",
  media: "urn:x-cast:com.google.cast.media",
};

export type TvStatus = {
  state: "playing" | "paused" | "buffering" | "finished" | "failed" | "stopped" | "taken";
  time: number;
  duration: number | null;
};
export type TvLink = Duplex & { localAddress?: string; remoteAddress?: string };
export type TvMedia = { url: string; type: string; title: string };

export type Tv = {
  localAddress: string;
  remoteAddress: string;
  launch: () => Promise<void>;
  /** Rejects with `Unplayable` when the device refuses the file. */
  load: (media: TvMedia, time: number) => Promise<void>;
  pause: () => void;
  play: () => void;
  seek: (time: number) => void;
  /** Closes the player on the device, then the connection. Waits for a player that is still starting. */
  stop: () => Promise<void>;
  close: () => void;
};

export class Unplayable extends Error {}

/** Cast devices sign their own certificates, so there is no authority to check them against. */
export function openTls(host: string, port: number, limit = 6000): Promise<TvLink> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, rejectUnauthorized: false });
    const timer = setTimeout(() => socket.destroy(new Error("The device does not answer.")), limit);
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
  });
}

type Fields = Record<string, unknown>;
type Waiter = { test: (data: Fields) => boolean; resolve: (data: Fields) => void; reject: (error: Error) => void };

const list = (value: unknown): Fields[] => (Array.isArray(value) ? (value as Fields[]) : []);

export function createTv(link: TvLink, on: { status: (status: TvStatus) => void; close: () => void }, beat = 5000): Tv {
  const me = `sender-${randomBytes(4).toString("hex")}`;
  const waiters = new Set<Waiter>();
  let requests = 0;
  let session: { id: string; transport: string } | null = null;
  let media: number | null = null;
  let duration: number | null = null;
  let heard = Date.now();
  let closed = false;
  let launching: Promise<unknown> | null = null;

  const send = (namespace: string, to: string, data: Fields) => {
    if (!closed && link.writable) link.write(encode({ from: me, to, namespace, data }));
  };

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    link.destroy();
    for (const waiter of [...waiters]) waiter.reject(new Error("The connection to the device is closed."));
    on.close();
  }

  /** Sends a request and waits for the first message that passes `test`, or for a refusal of this very request. */
  function ask(namespace: string, to: string, data: Fields, limit: number, test: (data: Fields, id: number) => boolean) {
    const requestId = (requests += 1);
    return new Promise<Fields>((resolve, reject) => {
      const end = () => {
        clearTimeout(timer);
        waiters.delete(waiter);
      };
      const waiter: Waiter = {
        test: (answer) => {
          const type = String(answer.type);
          if (answer.requestId === requestId && /FAILED|ERROR|INVALID|CANCELLED/.test(type)) {
            waiter.reject(type === "LOAD_FAILED" ? new Unplayable(type) : new Error(`The device answered ${type}.`));
            return false;
          }
          return test(answer, requestId);
        },
        resolve: (answer) => (end(), resolve(answer)),
        reject: (error) => (end(), reject(error)),
      };
      const timer = setTimeout(() => waiter.reject(new Error(`The device did not answer ${String(data.type)}.`)), limit);
      if (closed) return waiter.reject(new Error("The connection to the device is closed."));
      waiters.add(waiter);
      send(namespace, to, { ...data, requestId });
    });
  }

  const player = (data: Fields) =>
    list((data.status as Fields | undefined)?.applications).find((app) => app.appId === PLAYER && typeof app.transportId === "string");

  function readMedia(data: Fields) {
    const status = list(data.status).find((entry) => entry.mediaSessionId === media);
    if (media === null || status === undefined) return;
    const length = (status.media as Fields | undefined)?.duration;
    if (typeof length === "number" && length > 0) duration = length;
    const ended = { FINISHED: "finished", ERROR: "failed", CANCELLED: "stopped", INTERRUPTED: "taken" } as const;
    const states = { PLAYING: "playing", PAUSED: "paused", BUFFERING: "buffering", LOADING: "buffering" } as const;
    const reason = ended[status.idleReason as keyof typeof ended];
    // Idle without a reason: the player has the file and has not opened it yet.
    const state = status.playerState === "IDLE" ? (reason ?? "buffering") : (states[status.playerState as keyof typeof states] ?? "buffering");
    on.status({ state, time: typeof status.currentTime === "number" ? status.currentTime : 0, duration });
  }

  function onMessage({ from, namespace, data }: CastMessage) {
    heard = Date.now();
    if (namespace === NS.heartbeat) {
      if (data.type === "PING") send(NS.heartbeat, from, { type: "PONG" });
      return;
    }
    if (namespace === NS.connection && data.type === "CLOSE" && (from === RECEIVER || from === session?.transport)) return close();
    for (const waiter of [...waiters]) if (waiter.test(data)) waiter.resolve(data);
    if (namespace === NS.media && data.type === "MEDIA_STATUS") readMedia(data);
    // Someone closed the player from the remote, or started something else.
    if (data.type === "RECEIVER_STATUS" && session !== null && player(data)?.sessionId !== session.id) close();
  }

  const read = createReader(onMessage);
  link.on("data", (chunk: Buffer) => {
    if (closed) return;
    try {
      read(chunk);
    } catch {
      close();
    }
  });
  link.on("error", close);
  link.on("close", close);
  const heartbeat = setInterval(() => {
    if (Date.now() - heard > beat * 4) return close();
    send(NS.heartbeat, RECEIVER, { type: "PING" });
  }, beat);
  send(NS.connection, RECEIVER, { type: "CONNECT" });

  const control = (type: string, more: Fields = {}) => {
    if (session === null || media === null) return;
    send(NS.media, session.transport, { type, mediaSessionId: media, requestId: (requests += 1), ...more });
  };

  return {
    localAddress: link.localAddress ?? "",
    remoteAddress: link.remoteAddress ?? "",
    async launch() {
      // A TV on standby wakes up first, which takes seconds.
      // A player that another phone started may be reported first: only what follows the answer to this request counts.
      let answered = false;
      const launch = ask(NS.receiver, RECEIVER, { type: "LAUNCH", appId: PLAYER }, 25_000, (data, id) => {
        answered ||= data.requestId === id;
        return answered && player(data) !== undefined;
      });
      launching = launch.catch(() => undefined);
      const status = await launch;
      const app = player(status)!;
      session = { id: String(app.sessionId), transport: String(app.transportId) };
      send(NS.connection, session.transport, { type: "CONNECT" });
    },
    async load({ url, type, title }, time) {
      if (session === null) throw new Error("The player is not running.");
      media = null;
      duration = null;
      await ask(
        NS.media,
        session.transport,
        {
          type: "LOAD",
          autoplay: true,
          currentTime: time,
          media: { contentId: url, contentType: type, streamType: "BUFFERED", metadata: { metadataType: 0, title } },
        },
        30_000,
        (data, id) => {
          const [status] = list(data.status);
          if (data.type !== "MEDIA_STATUS" || data.requestId !== id || status === undefined) return false;
          // Set here and not after the wait: the next status can lie in the same packet.
          media = Number(status.mediaSessionId);
          return true;
        },
      );
    },
    pause: () => control("PAUSE"),
    play: () => control("PLAY"),
    seek: (time) => control("SEEK", { currentTime: time }),
    async stop() {
      // Cancelled while the player starts: it can be closed only once it is there.
      if (session === null && launching !== null && !closed) {
        await launching;
        await Promise.resolve();
      }
      const running = session;
      session = null;
      if (running !== null) {
        await ask(NS.receiver, RECEIVER, { type: "STOP", sessionId: running.id }, 1500, (data) => data.type === "RECEIVER_STATUS")
          .catch(() => undefined);
      }
      close();
    },
    close,
  };
}
