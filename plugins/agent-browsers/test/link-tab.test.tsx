// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { experimental_usePluginId } from "@get-bb/plugin-sdk/app";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SideTab } from "../link-tab";

const row = (thread: string, html: string) => `<div data-timeline-row-id="${thread}:message:1">${html}</div>`;
vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
vi.stubGlobal("WebSocket", class { static OPEN = 1; readyState = 0; close() {} });
beforeEach(() => void (document.body.innerHTML = ""));
afterEach(cleanup);

async function render({ openLinks = true, fails = false, accepts = true } = {}) {
  const messages = document.createElement("div");
  messages.innerHTML = row("thr_1", '<a id="a" href="https://github.com/acme/mono/pull/7">PR <b>7</b></a><a id="local" href="http://localhost:3000/">dev</a>') + row("thr_2", '<a id="other" href="https://github.com/acme">x</a>');
  document.body.append(messages);
  const asked: unknown[] = [];
  const closed: unknown[] = [];
  const opened = vi.fn(() => accepts);
  /** What bb gets when the plugin leaves a click alone. */
  const native = vi.fn((event: Event) => event.preventDefault());
  messages.addEventListener("click", native);
  const app = await loadPluginApp(() => import("../app"));
  renderSlot(app.threadHeaderRows[0]! as never, { threadId: "thr_1" } as never, {
    settings: { openLinks },
    experimental_panel: { openTab: opened },
    rpc: {
      state: () => ({ browsers: [], help: [] }),
      openLink: (input: unknown) => {
        asked.push(input);
        if (fails) throw new Error("Chrome is not running");
        return { browser: "work", tab: "T1" };
      },
      closeLink: (input: unknown) => (closed.push(input), { ok: true }),
    },
  } as never);
  return { asked, closed, opened, native, link: (id: string) => document.getElementById(id)! };
}

it("opens a link of the thread beside the chat, whatever is inside it", async () => {
  const { asked, opened, native, link } = await render();
  fireEvent.click(link("a").querySelector("b")!);
  await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
  expect(asked).toEqual([{ url: "https://github.com/acme/mono/pull/7", threadId: "thr_1" }]);
  expect(opened).toHaveBeenCalledWith(expect.objectContaining({ title: "PR 7", params: { url: "https://github.com/acme/mono/pull/7", browser: "work", tab: "T1" } }));
  expect(native).not.toHaveBeenCalled();
});

it("leaves to bb a local server, another thread, a click with a key held, and everything while it is off", async () => {
  const { asked, native, link } = await render();
  fireEvent.click(link("local"));
  fireEvent.click(link("other"));
  fireEvent.click(link("a"), { metaKey: true });
  expect(native).toHaveBeenCalledTimes(3);
  cleanup();
  document.body.innerHTML = "";
  const off = await render({ openLinks: false });
  fireEvent.click(off.link("a"));
  expect(off.native).toHaveBeenCalledTimes(1);
  expect([...asked, ...off.asked]).toEqual([]);
});

it("gives the click back to bb when the browser or the side panel refuses", async () => {
  const fails = await render({ fails: true });
  fireEvent.click(fails.link("a"));
  await waitFor(() => expect(fails.native).toHaveBeenCalledTimes(1));
  expect(fails.opened).not.toHaveBeenCalled();
  cleanup();
  document.body.innerHTML = "";
  const refused = await render({ accepts: false });
  fireEvent.click(refused.link("a"));
  await waitFor(() => expect(refused.native).toHaveBeenCalledTimes(1));
  expect(refused.closed).toEqual([{ browser: "work", tab: "T1" }]);
});

it("closes Chrome's tab when its tab in bb is gone", async () => {
  const app = await loadPluginApp(() => import("../app"));
  const closed: unknown[] = [];
  let pluginId = "";
  const params = { url: "https://github.com/acme", browser: "work", tab: "T1" };
  const panel = { open: true, selectedKey: null, tabs: [] as unknown[] };
  const Catcher = app.threadHeaderRows[0]!.component as unknown as (props: { threadId: string }) => ReactNode;
  function Probe({ turn }: { turn: number }) {
    pluginId = experimental_usePluginId();
    return <Catcher key="same" threadId="thr_1" data-turn={turn} {...({} as object)} />;
  }
  const slot = renderSlot({ component: Probe }, { turn: 0 }, {
    settings: { openLinks: true },
    experimental_panelTabs: panel,
    rpc: { state: () => ({ browsers: [], help: [] }), closeLink: (input: unknown) => (closed.push(input), { ok: true }) },
  } as never);
  const show = (tabs: unknown[]) => {
    panel.tabs = tabs;
    slot.lifecycle.rerender(<Probe turn={Math.random()} />);
  };
  show([{ key: "k", title: "PR", status: null, closable: true, detail: { kind: "plugin", pluginId, tab: { id: "link" }, params } }]);
  expect(closed).toEqual([]);
  show([]);
  await waitFor(() => expect(closed).toEqual([{ browser: "work", tab: "T1" }]));
});

it("offers to try again when the browser does not answer", async () => {
  let up = false;
  const slot = renderSlot({ component: SideTab }, { threadId: "thr_1", params: { url: "https://github.com/acme", browser: "work", tab: "T1" } }, {
    rpc: {
      openLink: () => {
        if (!up) throw new Error("Chrome is not running");
        return { browser: "work", tab: "T1" };
      },
    },
  } as never);
  const button = await slot.findByText("Try again");
  up = true;
  fireEvent.click(button);
  await waitFor(() => expect(slot.queryByText("Try again")).toBeNull());
  expect(slot.queryByText("Chrome is not running")).toBeNull();
});
