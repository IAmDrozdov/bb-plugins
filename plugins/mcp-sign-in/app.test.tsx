// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WaitingServer } from "./server";

const waiting: WaitingServer = {
  server: "tracker",
  seqs: [8, 621],
  signingIn: false,
  url: null,
  error: null,
};

/** The markup bb 0.51 gives a warning row. */
function addRow(seq: number, title = "needs you to sign in again") {
  const row = document.createElement("div");
  row.dataset.timelineRowId = `thr_1:op:warning:${seq}`;
  row.innerHTML = `<div><div class="group/timeline-row"><button type="button" aria-expanded="false"><span>${title}</span></button></div><div>details</div></div>`;
  document.body.append(row);
  return row;
}

async function render(initial: WaitingServer[]) {
  const state = { servers: initial };
  const app = await loadPluginApp(() => import("./app"));
  const ok = () => ({ ok: true });
  const slot = renderSlot(
    app.appOverlays[0]! as never,
    {} as never,
    {
      rpc: {
        list: () => ({ servers: state.servers }),
        signIn: ok,
        cancel: ok,
      },
    } as never,
  );
  const calls = (method: string) =>
    slot.inspection.rpcCalls.filter((call) => call.method === method);
  return { state, slot, calls };
}

beforeEach(() => {
  document.body.innerHTML = "";
});
afterEach(cleanup);

it("puts the button right after the title and never toggles the row", async () => {
  const row = addRow(8);
  const toggled = vi.fn();
  const title = row.querySelector("button")!;
  title.addEventListener("click", toggled);
  const { calls } = await render([waiting]);
  const button = await within(row).findByRole("button", {
    name: "Sign in to tracker",
  });
  expect(button.textContent).toContain("Sign in with browser");
  expect(title.contains(button)).toBe(false);
  expect(title.nextElementSibling!.contains(button)).toBe(true);
  fireEvent.click(button);
  await waitFor(() =>
    expect(calls("signIn").map((call) => call.input)).toEqual([
      { threadId: "thr_1", server: "tracker" },
    ]),
  );
  expect(toggled).not.toHaveBeenCalled();
});

it("leaves other warnings untouched", async () => {
  const row = addRow(300, "Bash was denied automatically");
  const before = row.outerHTML;
  const { calls } = await render([waiting]);
  await waitFor(() => expect(calls("list").length).toBeGreaterThan(0));
  await act(async () => {});
  expect(row.outerHTML).toBe(before);
});

it("finds a row that bb adds later", async () => {
  await render([waiting]);
  const row = addRow(621);
  expect(
    await within(row).findByRole("button", { name: "Sign in to tracker" }),
  ).toBeTruthy();
});

it("follows the sign-in, then gives the row back as it was", async () => {
  const row = addRow(8);
  const { state, slot } = await render([waiting]);
  await within(row).findByRole("button", { name: "Sign in to tracker" });

  state.servers = [
    { ...waiting, signingIn: true, url: "https://auth.test/authorize" },
  ];
  await slot.behavior.emitRealtime("changed", null);
  const link = await within(row).findByRole("link", {
    name: "Finish in your browser",
  });
  expect(link.getAttribute("href")).toBe("https://auth.test/authorize");

  state.servers = [];
  await slot.behavior.emitRealtime("changed", null);
  await waitFor(() => expect(row.querySelectorAll("button")).toHaveLength(1));
  expect(row.querySelector<HTMLElement>("button")!.style.width).toBe("");
});

it("shows why a sign-in failed and offers another try", async () => {
  const row = addRow(8);
  await render([{ ...waiting, error: "denied" }]);
  expect((await within(row).findByRole("alert")).textContent).toBe("denied");
  expect(within(row).getByText("Try again")).toBeTruthy();
});
