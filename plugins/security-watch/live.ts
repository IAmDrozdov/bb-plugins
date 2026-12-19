// Keeps the summaries current: a folder watch while nothing happens, a short poll while an audit or a fix goes.
import { watch, type FSWatcher } from "node:fs";
import { isMoving, nextTurn } from "./model";
import type { Snapshot, Store } from "./store";

export const ACTIVE_MS = 1000;
/** While the folder cannot be watched, because it does not exist yet. */
export const UNWATCHED_MS = 5_000;
/** A missed file event must not hide a change for good. */
export const IDLE_MS = 10 * 60_000;
const SETTLE_MS = 150;

export function isActive(snapshot: Snapshot): boolean {
  return snapshot.runs.some((run) => run.state === "running") || snapshot.fixes.some(isMoving);
}

/** How long to wait for the next look at the folder. */
export function nextDelay(snapshot: Snapshot, watched: boolean, now: number): number {
  if (isActive(snapshot)) return ACTIVE_MS;
  const turn = nextTurn(snapshot, now);
  return Math.min(watched ? IDLE_MS : UNWATCHED_MS, turn === null ? Infinity : Math.max(0, turn - now));
}

export function createLive(store: Store, now: () => number, warn: (message: string) => void) {
  let sleeper: (() => void) | null = null;
  /** An event came while a scan ran: look again right after it. */
  let dirty = false;
  let eagerUntil = 0;
  const wake = () => {
    if (sleeper === null) dirty = true;
    else sleeper();
  };

  return {
    /** Look at the folder now, such as after a setting changed. */
    wake,
    /** The engine was just asked to do something: look often until its record appears. */
    expect(ms: number) {
      eagerUntil = now() + ms;
      wake();
    },

    async run(signal: AbortSignal): Promise<void> {
      let watcher: FSWatcher | null = null;
      let watched: string | null = null;
      let unwatchable: string | null = null;
      let refused: string | null = null;
      const unwatch = () => {
        watcher?.close();
        watcher = null;
        watched = null;
      };
      const follow = (folder: string) => {
        if (watched === folder) return;
        unwatch();
        try {
          watcher = watch(folder, { recursive: true, persistent: false }, () => wake());
          watched = folder;
          unwatchable = null;
          watcher.on("error", (error) => {
            warn(`the folder watch stopped: ${String(error)}`);
            unwatch();
            wake();
          });
        } catch (error) {
          if (unwatchable !== folder) warn(`cannot watch ${folder}: ${String(error)}`);
          unwatchable = folder;
        }
      };
      try {
        while (!signal.aborted) {
          let delay = UNWATCHED_MS;
          dirty = false;
          try {
            const snapshot = await store.refresh();
            if (snapshot.error !== refused && snapshot.error !== null) warn(snapshot.error);
            refused = snapshot.error;
            if (snapshot.exists && snapshot.error === null) follow(snapshot.folder);
            else unwatch();
            delay = nextDelay(snapshot, watched !== null, now());
          } catch (error) {
            warn(`could not read the state folder: ${String(error)}`);
          }
          if (signal.aborted) break;
          if (now() < eagerUntil) delay = Math.min(delay, ACTIVE_MS);
          if (dirty) delay = SETTLE_MS;
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              signal.removeEventListener("abort", done);
              sleeper = null;
              resolve();
            };
            let timer = setTimeout(done, delay);
            let settling = false;
            signal.addEventListener("abort", done, { once: true });
            sleeper = () => {
              if (settling) return;
              // Several files change together; look once after them.
              settling = true;
              clearTimeout(timer);
              timer = setTimeout(done, SETTLE_MS);
            };
          });
        }
      } finally {
        unwatch();
      }
    },
  };
}
