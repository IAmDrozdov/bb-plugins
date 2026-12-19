import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RawEvent } from "../events";
import { TaskIndex } from "../task-index";
import { commandEvents } from "./fixtures";

/** An index over a thread whose started items appear only once `visible` is set. */
function index(events: RawEvent[]) {
  const state = { visible: false, pages: 0 };
  const sdk = {
    threads: {
      events: {
        list: async (args: { types?: readonly string[] }) => {
          state.pages += 1;
          return state.visible ? events.filter((event) => !args.types || args.types.includes(event.type)) : [];
        },
      },
    },
  };
  return { state, tasks: new TaskIndex(() => sdk as never) };
}

describe("looking for a task's start", () => {
  beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => vi.useRealTimers());

  it("looks again within seconds when the start lands late, then backs off for one never found", async () => {
    const { started, parent } = commandEvents("t-i157");
    const { state, tasks } = index([started, parent]);
    expect(await tasks.start("thr_1", "t-i157")).toBeNull();
    expect(state.pages).toBe(1);
    expect(await tasks.start("thr_1", "t-i157")).toBeNull();
    expect(state.pages).toBe(1);
    vi.advanceTimersByTime(5_000);
    state.visible = true;
    expect((await tasks.start("thr_1", "t-i157"))?.start.itemId).toBe("t-i157");

    expect(await tasks.start("thr_1", "gone")).toBeNull();
    vi.advanceTimersByTime(5_000);
    expect(await tasks.start("thr_1", "gone")).toBeNull();
    const after = state.pages;
    vi.advanceTimersByTime(30_000);
    expect(await tasks.start("thr_1", "gone")).toBeNull();
    expect(state.pages).toBe(after);
  });
});
