// The notification mode as the page shows it: the last click wins, whatever order the answers come in.
import type { NotifyMode } from "./notify";

export interface ModeState {
  /** Null until the first read. */
  mode: NotifyMode | null;
  failed: boolean;
}
export interface ModeCalls {
  read(): Promise<NotifyMode>;
  write(mode: NotifyMode): Promise<NotifyMode>;
}

export function createModeStore() {
  let state: ModeState = { mode: null, failed: false };
  /** Grows with every click; a read that began before it is out of date. */
  let clicks = 0;
  let wanted: NotifyMode | null = null;
  let writing = false;
  const readers = new Set<() => void>();
  const set = (mode: NotifyMode | null, failed = false) => {
    if (mode === state.mode && failed === state.failed) return;
    state = { mode, failed };
    for (const reader of readers) reader();
  };

  async function load({ read }: ModeCalls): Promise<void> {
    const before = clicks;
    try {
      const mode = await read();
      if (before === clicks && !writing) set(mode);
    } catch {
      // A mode that is known stays on screen.
      if (before === clicks && state.mode === null) set(null, true);
    }
  }

  /** Writes go one at a time, and only the newest of the waiting ones. */
  async function choose(mode: NotifyMode, calls: ModeCalls): Promise<void> {
    clicks += 1;
    wanted = mode;
    set(mode);
    if (writing) return;
    writing = true;
    let saved: NotifyMode | null = null;
    try {
      while (wanted !== null) {
        const next: NotifyMode = wanted;
        wanted = null;
        saved = await calls.write(next);
      }
    } catch (error) {
      wanted = null;
      saved = null;
      throw error;
    } finally {
      writing = false;
      if (saved !== null) set(saved);
      else await load(calls);
    }
  }

  return {
    get: () => state,
    subscribe(reader: () => void) {
      readers.add(reader);
      return () => {
        readers.delete(reader);
      };
    },
    load,
    choose,
  };
}
