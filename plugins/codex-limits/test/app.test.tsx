// @vitest-environment jsdom
import { act, cleanup, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Limit } from "../limits";

/** The markup bb 0.52 gives an error row. */
function addRow(seq: number) {
  const row = document.createElement("div");
  row.dataset.timelineRowId = `thr_1:error:${seq}`;
  row.innerHTML = `<div class="w-full"><button type="button" aria-expanded="true"><span>Provider rate limit reached</span></button><pre>Your workspace is out of credits.</pre></div>`;
  document.body.append(row);
  return row;
}

async function render(limits: Limit[]) {
  const asked: unknown[] = [];
  const state = { limits };
  const app = await loadPluginApp(() => import("../app"));
  const slot = renderSlot(app.appOverlays[0]! as never, {} as never, {
    rpc: { limits: (input: unknown) => (asked.push(input), { limits: state.limits }) },
  } as never);
  return { asked, slot, state };
}

const limit: Limit = { seq: 12, window: "five-hour", resetsAt: Date.now() + 3_600_000, next: "waiting", said: "Out of credits." };
const note = (row: HTMLElement) => row.querySelector<HTMLElement>("[data-codex-limit-note]");

beforeEach(() => void (document.body.innerHTML = ""));
afterEach(cleanup);

it("puts the note into the row of the limit and keeps the answer of Codex at hand", async () => {
  const row = addRow(12);
  const other = addRow(20);
  const { asked } = await render([limit]);
  await waitFor(() => expect(note(row)?.textContent).toContain("The 5-hour Codex limit is used up"));
  expect(note(row)!.textContent).toContain("the thread goes on by itself");
  expect(note(row)!.title).toBe("Codex said: Out of credits.");
  expect(row.hasAttribute("data-codex-limit")).toBe(true);
  expect(note(other)).toBeNull();
  expect(other.hasAttribute("data-codex-limit")).toBe(false);
  expect(asked).toEqual([{ threadId: "thr_1", seqs: [20, 12] }]);
});

it("finds a row that comes later and gives bb's row back when it is gone", async () => {
  const { slot } = await render([limit]);
  const row = addRow(12);
  await waitFor(() => expect(note(row)).not.toBeNull());
  act(() => slot.unmount());
  expect(note(row)).toBeNull();
  expect(row.hasAttribute("data-codex-limit")).toBe(false);
  expect(row.querySelector("pre")).not.toBeNull();
});
