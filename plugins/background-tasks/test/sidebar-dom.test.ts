// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DURATION_MS } from "../motion";
import type { RunningTask } from "../shared";
import { toggleFold, useFolded } from "../fold";
import { placeFold } from "../fold-button";
import { findAnchors, placeAfter, repositionAll } from "../sidebar-dom";
import { FADE_MS, useTracked } from "../sidebar-rows";
import { stringsFor } from "../strings";
import { INITIAL, parseParams, reduce, summaryOf } from "../task-tab";

/** The parts of bb 0.52's thread-list markup this plugin relies on. */
function sidebar() {
  document.body.innerHTML = `
    <div data-bb-plugin="thread-list">
      <div data-sidebar-windowed-item="">
        <div class="group">
          <div data-sidebar-rename-row="" style="padding-left: 8px">
            <button aria-expanded="true" aria-label="Collapse"></button>
            <a data-sidebar-thread-id="thr_parent" data-sidebar-thread-shortcut-target="" href="#">Parent</a>
            <button aria-expanded="false" aria-haspopup="menu">…</button>
          </div>
          <div class="children">
            <div data-sidebar-windowed-item="">
              <div data-sidebar-rename-row="" style="padding-left: 32px"><a data-sidebar-thread-id="thr_child" href="#">Child</a><span><span class="wrap"><span class="bb-thread-title">Child</span></span></span></div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <nav><a data-sidebar-thread-id="thr_parent" href="#">Elsewhere</a></nav>`;
}

beforeEach(sidebar);

describe("finding rows", () => {
  it("finds the rows of the asked threads in bb's list only, with indent and fold state", () => {
    const anchors = findAnchors(new Set(["thr_parent", "thr_child"]));
    expect(anchors.map(({ threadId, padding, collapsed }) => ({ threadId, padding, collapsed }))).toEqual([
      { threadId: "thr_parent", padding: 8, collapsed: false },
      { threadId: "thr_child", padding: 32, collapsed: false },
    ]);
    document.querySelector('[aria-label="Collapse"]')!.setAttribute("aria-expanded", "false");
    expect(findAnchors(new Set(["thr_parent"]))[0]!.collapsed).toBe(true);
    expect(findAnchors(new Set())).toEqual([]);
  });

  it("keeps a placed node right after its row, and drops it when bb removes the row", () => {
    const [anchor] = findAnchors(new Set(["thr_child"]));
    const node = document.createElement("div");
    const release = placeAfter(node, anchor!.row);
    expect(anchor!.row.nextElementSibling).toBe(node);
    const replacement = anchor!.row.cloneNode(true) as HTMLElement;
    anchor!.row.parentElement!.append(replacement);
    anchor!.row.remove();
    repositionAll();
    expect(node.isConnected).toBe(false);
    release();
    expect(node.isConnected).toBe(false);
  });

  it("moves a placed node back when bb inserts its own node in between", () => {
    const [anchor] = findAnchors(new Set(["thr_parent"]));
    const node = document.createElement("div");
    const release = placeAfter(node, anchor!.row);
    anchor!.row.after(document.createElement("span"));
    repositionAll();
    expect(anchor!.row.nextElementSibling).toBe(node);
    release();
  });

  it("carries none of the attributes bb counts as a thread row", () => {
    const [anchor] = findAnchors(new Set(["thr_parent"]));
    const node = document.createElement("div");
    node.setAttribute("data-background-tasks", "thr_parent");
    placeAfter(node, anchor!.row)();
    expect(document.querySelectorAll("[data-sidebar-thread-id]")).toHaveLength(3);
  });
});

describe("folding the rows of a thread without child threads", () => {
  it("draws a chevron after the title that bb's own is not mistaken for", () => {
    const [anchor] = findAnchors(new Set(["thr_child"]));
    expect(anchor!.chevron).toBe(false);
    const onToggle = vi.fn();
    const onRow = vi.fn();
    anchor!.row.addEventListener("click", onRow);
    const fold = placeFold(anchor!.row, onToggle)!;
    const button = anchor!.row.querySelector<HTMLButtonElement>("[data-bbt-fold]")!;
    expect(button.previousElementSibling!.matches(".wrap[data-bbt-title]")).toBe(true);
    fold.update(false, stringsFor("en"));
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-label")).toBe("Hide background tasks");
    expect(findAnchors(new Set(["thr_child"]))[0]!.chevron).toBe(false);
    button.click();
    expect(onToggle).toHaveBeenCalledOnce();
    expect(onRow).not.toHaveBeenCalled();
    fold.update(true, stringsFor("ru"));
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-label")).toBe("Показать фоновые задачи");
    fold.remove();
    expect(anchor!.row.querySelector("[data-bbt-fold], [data-bbt-title]")).toBeNull();
    expect(findAnchors(new Set(["thr_parent"]))[0]!.chevron).toBe(true);
  });

  it("remembers what is folded", () => {
    const { result } = renderHook(() => useFolded("thr_child"));
    expect(result.current).toBe(false);
    act(() => toggleFold("thr_child"));
    expect(result.current).toBe(true);
    expect(localStorage.getItem("bb.background-tasks.folded")).toContain("thr_child");
    act(() => toggleFold("thr_child"));
    expect(result.current).toBe(false);
  });
});

describe("the task tab", () => {
  it("accepts only its own params", () => {
    expect(parseParams({ threadId: "thr_1", itemId: "i1" })).toEqual({ threadId: "thr_1", itemId: "i1" });
    expect(parseParams(null)).toBeNull();
    expect(parseParams({ threadId: "thr_1" })).toBeNull();
    expect(parseParams(["thr_1", "i1"])).toBeNull();
  });

  it("appends command output and follows the cursor", () => {
    const task = { itemId: "i", kind: "command", description: "d", command: null, agentLabel: null, startedAt: 1, endedAt: null, state: "running", exitCode: null, summary: null, error: null, stoppable: true, usage: null } as const;
    const chunk = (text: string, cursor: number, reset: boolean) => ({ task, output: { kind: "command" as const, chunk: { found: true, text, cursor, reset, skippedBytes: 0 } }, outputError: null, files: null, flowKey: null });
    let state = reduce(INITIAL, { type: "view", view: chunk("a\n", 2, true) });
    state = reduce(state, { type: "view", view: chunk("b\n", 4, false) });
    expect(state.output.text).toBe("a\nb\n");
    expect(state.cursor).toEqual({ kind: "command", offset: 4 });
    state = reduce(state, { type: "view", view: { task, output: null, outputError: "host offline", files: null, flowKey: null } });
    expect(state.output.text).toBe("a\nb\n");
    expect(state.outputError).toBe("host offline");
  });
});

describe("which threads keep their task rows", () => {
  const task = (itemId: string): RunningTask => ({ itemId, kind: "command", description: itemId, startedAt: null, stoppable: true });
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keeps a thread whose last task ended in every committed render until its rows have faded", () => {
    const committed: string[][] = [];
    const { rerender } = renderHook(
      ({ tasks }) => {
        const tracked = useTracked(tasks);
        useLayoutEffect(() => void committed.push([...tracked].sort()));
        return tracked;
      },
      { initialProps: { tasks: { thr_a: [task("a1")], thr_b: [task("b1")] } as Record<string, RunningTask[]> } },
    );
    rerender({ tasks: { thr_a: [], thr_b: [task("b1")] } });
    act(() => vi.advanceTimersByTime(100));
    // Another thread's list changing meanwhile must not cancel the pending removal.
    rerender({ tasks: { thr_a: [], thr_b: [task("b1"), task("b2")] } });
    expect(committed.every((ids) => ids.includes("thr_a"))).toBe(true);
    act(() => vi.advanceTimersByTime(FADE_MS + DURATION_MS + 100));
    expect(committed.at(-1)).toEqual(["thr_b"]);
  });
});

describe("the end summary of a command", () => {
  it("is left out when it only repeats the description, and cut to its first line otherwise", () => {
    expect(summaryOf("Test counter", "Test counter")).toBeNull();
    expect(summaryOf(null, "x")).toBeNull();
    expect(summaryOf("Build failed with exit code 2\nmore", "Build")).toBe("Build failed with exit code 2");
    expect(summaryOf('Background command "Build" completed (exit code 0)', "Build")).toBeNull();
    expect(summaryOf('Background command "Build" was stopped after reaching its background time limit', "Build")).not.toBeNull();
  });
});
