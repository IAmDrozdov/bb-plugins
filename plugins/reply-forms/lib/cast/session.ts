// What is on the TV now: one video at a time, from the click to the end, with everything it opened closed after it.
import type { MediaFile } from "../media.ts";
import type { Converted } from "./convert.ts";
import type { CastTarget } from "./find.ts";
import type { Share } from "./share.ts";
import { Unplayable, type Tv, type TvStatus } from "./tv.ts";

const PAUSE_LIMIT = 30 * 60_000;
const FAILURE_SHOWN = 60_000;
/** How long an unloading plugin waits for a TV to close its player. */
const LAST_WAIT = 4000;
/** A list this old is looked up again before a device is called missing. */
const LIST_FRESH = 60_000;

export type CastError = "no-file" | "no-device" | "unreachable" | "unplayable" | "blocked" | "lost";
export type CastState = {
  report: string;
  src: string;
  device: string;
  phase: "connecting" | "converting" | "playing" | "paused" | "buffering" | "failed";
  error: CastError | null;
  time: number;
  duration: number | null;
};
export type CastStart = { report: string; src: string; device: string; time: number };
export type CastAction = { action: "play" | "pause" | "stop" } | { action: "seek"; time: number };

export type CastParts = {
  findFile: (report: string, src: string) => Promise<MediaFile | null>;
  findTargets: () => Promise<CastTarget[]>;
  connect: (target: CastTarget, on: { status: (status: TvStatus) => void; close: () => void }) => Promise<Tv>;
  share: (file: MediaFile, to: { host: string; only: string }) => Promise<Share>;
  convert: (file: MediaFile, signal: AbortSignal) => Promise<Converted>;
  changed: (state: CastState | null) => void;
  warn: (message: string) => void;
};

type Job = {
  state: CastState;
  /** When `state.time` was true, to count the seconds since. */
  at: number;
  abort: AbortController;
  target: CastTarget | null;
  tv: Tv | null;
  share: Share | null;
  file: MediaFile | null;
  converted: Converted | null;
  pause: NodeJS.Timeout | null;
  closing: Promise<void> | null;
};

class Failed extends Error {
  code: CastError;
  constructor(code: CastError, cause?: unknown) {
    super(code, { cause });
    this.code = code;
  }
}

export function createCasting(parts: CastParts) {
  let job: Job | null = null;
  let shown: NodeJS.Timeout | null = null;
  let targets: { list: CastTarget[]; at: number } = { list: [], at: 0 };
  let search: Promise<CastTarget[]> | null = null;
  /** Done when every earlier video has left its TV. */
  let settled: Promise<unknown> = Promise.resolve();

  /** Two readers share one search. A device that was asleep and did not answer stays until the next one. */
  function devices(): Promise<CastTarget[]> {
    search ??= parts.findTargets()
      .then((list) => {
        targets = { list, at: Date.now() };
        return list;
      })
      .finally(() => {
        search = null;
      });
    return search;
  }

  const current = (): CastState | null => (job === null ? null : now(job));

  function now({ state, at }: Job): CastState {
    if (state.phase !== "playing") return state;
    const time = state.time + (Date.now() - at) / 1000;
    return { ...state, time: state.duration === null ? time : Math.min(time, state.duration) };
  }

  function update(of: Job, change: Partial<CastState>) {
    of.state = { ...of.state, ...change };
    of.at = Date.now();
    if (of.pause !== null) clearTimeout(of.pause);
    // The file must not stay open to the network because a pause was forgotten.
    of.pause = of.state.phase === "paused" ? setTimeout(() => void end(of), PAUSE_LIMIT) : null;
    if (job === of) parts.changed(of.state);
  }

  /** `leave` keeps the player on the TV: someone else shows a video in it. */
  function release(of: Job, leave = false): Promise<void> {
    of.abort.abort();
    if (of.pause !== null) clearTimeout(of.pause);
    if (of.closing === null) {
      of.closing = (async () => {
        of.share?.close();
        if (leave) of.tv?.close();
        else await of.tv?.stop();
        await of.converted?.remove();
      })().catch((error: unknown) => parts.warn(`cast: could not clean up, ${String(error)}`));
      settled = Promise.all([settled, of.closing]);
    }
    return of.closing;
  }

  async function end(of: Job, error: CastError | null = null, leave = false) {
    if (of.abort.signal.aborted) return of.closing ?? undefined;
    if (error !== null) {
      update(of, { phase: "failed", error });
      shown = setTimeout(() => {
        if (job === of) clear();
      }, FAILURE_SHOWN);
    } else if (job === of) clear();
    await release(of, leave);
  }

  function clear() {
    if (shown !== null) clearTimeout(shown);
    shown = null;
    job = null;
    parts.changed(null);
  }

  /** Connects to the TV and starts its player. */
  async function open(of: Job) {
    const tv: Tv = await parts.connect(of.target!, {
      status: (status) => of.tv === tv && onStatus(of, status),
      close: () => {
        if (of.tv !== tv) return;
        of.tv = null;
        // An idle player closes itself after a few minutes. A longer conversion opens it again.
        if (of.state.phase === "converting") return;
        // During playback the remote may have closed the player, or the TV went off: both end the show quietly.
        void end(of, of.state.phase === "connecting" ? "lost" : null);
      },
    });
    if (of.abort.signal.aborted) return tv.close();
    of.tv = tv;
    await tv.launch();
  }

  async function load(of: Job, file: MediaFile) {
    const tv = of.tv!;
    of.share?.close();
    of.share = await parts.share(file, { host: tv.localAddress, only: tv.remoteAddress });
    if (of.abort.signal.aborted) return of.share.close();
    await tv.load({ url: of.share.url, type: file.type, title: file.name.replace(/\.[^.]+$/, "") }, of.state.time);
  }

  /** The device refused the file: it gets a copy in the format all of them play, once. */
  async function convert(of: Job) {
    const refused = () => (of.share?.asked() === false ? "blocked" : "unplayable");
    if (of.converted !== null || of.state.phase === "converting") throw new Failed(refused());
    update(of, { phase: "converting" });
    try {
      const copy = await parts.convert(of.file!, of.abort.signal);
      if (of.abort.signal.aborted) return void (await copy.remove());
      of.converted = copy;
    } catch (error) {
      throw new Failed(refused(), error);
    }
    update(of, { phase: "connecting" });
    if (of.tv === null) await open(of);
    if (of.abort.signal.aborted) return;
    await load(of, of.converted.file).catch((error: unknown) => {
      throw error instanceof Unplayable ? new Failed(refused(), error) : error;
    });
  }

  function failed(of: Job, error: unknown) {
    if (of.abort.signal.aborted) return;
    const reason = error instanceof Failed ? error : new Failed("unreachable", error);
    parts.warn(`cast: ${reason.code}${reason.cause instanceof Error ? `, ${reason.cause.message}` : ""}`);
    void end(of, reason.code);
  }

  function onStatus(of: Job, { state, time, duration }: TvStatus) {
    if (of.abort.signal.aborted || of.state.phase === "converting") return;
    if (state === "finished" || state === "stopped") return void end(of);
    if (state === "taken") return void end(of, null, true);
    // The TV reports only changes: the place it failed at is counted from the last one.
    if (state === "failed") of.state = now(of);
    if (state === "failed") return void convert(of).catch((error: unknown) => failed(of, error));
    // A player that is still opening the file reports 0, not the place it was asked to start from.
    update(of, { phase: state, time: state === "buffering" && time === 0 ? of.state.time : time, duration });
  }

  async function run(of: Job, device: string) {
    of.file = await parts.findFile(of.state.report, of.state.src);
    if (of.file === null || !of.file.type.startsWith("video/")) throw new Failed("no-file");
    let target = targets.list.find((entry) => entry.id === device);
    if (target === undefined || Date.now() - targets.at > LIST_FRESH) {
      target = (await devices()).find((entry) => entry.id === device) ?? target;
    }
    if (target === undefined) throw new Failed("no-device");
    if (of.abort.signal.aborted) return;
    of.target = target;
    update(of, { device: target.name });
    await open(of);
    if (of.abort.signal.aborted) return;
    try {
      await load(of, of.file);
    } catch (error) {
      if (!(error instanceof Unplayable)) throw error;
      await convert(of);
    }
  }

  return {
    devices,
    current,
    /** Returns at once; what happens next comes through `changed`. */
    async start({ report, src, device, time }: CastStart): Promise<CastState> {
      const before = job;
      if (shown !== null) clearTimeout(shown);
      shown = null;
      const next: Job = {
        state: {
          report, src, time, duration: null, phase: "connecting", error: null,
          device: targets.list.find((entry) => entry.id === device)?.name ?? "",
        },
        at: Date.now(), abort: new AbortController(), target: null, tv: null, share: null, file: null, converted: null, pause: null, closing: null,
      };
      job = next;
      parts.changed(next.state);
      void (async () => {
        // The old player closes first, or its end would close the new one on the same TV.
        if (before !== null) void release(before);
        await settled;
        if (!next.abort.signal.aborted) await run(next, device);
      })().catch((error: unknown) => failed(next, error));
      return next.state;
    },
    control(command: CastAction): CastState | null {
      if (job === null) return null;
      if (command.action === "stop") {
        const last = job;
        if (last.state.phase === "failed") clear();
        else void end(last);
        return null;
      }
      const { tv, state } = job;
      if (tv === null || !["playing", "paused", "buffering"].includes(state.phase)) return current();
      if (command.action === "seek") {
        tv.seek(command.time);
        update(job, { time: command.time });
      } else tv[command.action]();
      return current();
    },
    async dispose() {
      const last = job;
      job = null;
      if (shown !== null) clearTimeout(shown);
      if (last !== null) {
        parts.changed(null);
        void release(last);
      }
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([settled, new Promise((resolve) => (timer = setTimeout(resolve, LAST_WAIT)))]);
      clearTimeout(timer);
      last?.tv?.close();
    },
  };
}
export type Casting = ReturnType<typeof createCasting>;
