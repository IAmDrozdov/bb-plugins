import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Chrome } from "../chrome";
import { createPlugin } from "../server";

const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));

async function make(mode: "agent" | null = "agent", settings: Record<string, string | boolean> = {}) {
  const send = vi.fn(async () => ({}));
  const callRpc = vi.fn(async () => ({}));
  const chrome = {
    running: vi.fn(async () => (mode === null ? null : { pid: 1, mode })),
    ensure: vi.fn(async () => false),
    hide: vi.fn(async () => undefined),
    restart: vi.fn(async () => undefined),
    states: vi.fn(async () => []),
  };
  const { bb, harness } = createFakePluginHost({ pluginId: "agent-browsers", settings, sdk: { threads: { send }, plugins: { callRpc } } } as never);
  await createPlugin(() => chrome as unknown as Chrome)(bb);
  return { harness, chrome, send, callRpc };
}
const ask = ["ask", "--browser", "work", "--why", "Войди в\nAcme"];

describe("the plugin", () => {
  it("keeps the browsers running only when that is on", async () => {
    for (const [enabled, times] of [[false, 0], [true, 2]] as const) {
      const { harness, chrome } = await make("agent", { enabled });
      const service = harness.behavior.runService("keep-running");
      await vi.waitFor(() => expect(chrome.ensure).toHaveBeenCalledTimes(times));
      service.controller.abort();
      await service.done;
    }
  });

  it("refuses to ask for help in a browser that does not run", async () => {
    const { harness } = await make(null);
    const result = await harness.behavior.runCli(ask, { threadId: "thr_abcd1234" } as never);
    expect(result.exitCode).not.toBe(0);
  });

  it("notifies the user, and sends the agent on without its own words once they are done", async () => {
    // A stand-in for Chrome's port: it refuses the debugging connection, so the tab stays unknown.
    const { harness, send, callRpc } = await make();
    const cdp = await import("../cdp");
    vi.spyOn(cdp, "connectCdp").mockResolvedValue({ call: async () => ({ targetInfos: [] }), onEvent: () => undefined, onClose: () => undefined, close: () => undefined });
    for (let twice = 0; twice < 2; twice++) expect((await harness.behavior.runCli(ask, { threadId: "thr_abcd1234" } as never)).exitCode).toBe(0);
    const state = (await harness.behavior.callRpc("state", null)) as { help: { id: string; why: string }[] };
    expect(state.help).toMatchObject([{ why: "Войди в Acme", threadId: "thr_abcd1234", browser: "work" }]);
    expect(callRpc).toHaveBeenCalledWith(expect.objectContaining({ method: "notifications.send" }));
    await harness.behavior.callRpc("helpDone", { id: state.help[0]!.id });
    expect(JSON.stringify(send.mock.calls)).toContain("“Work”. Go on");
    expect(JSON.stringify(send.mock.calls)).not.toContain("Acme");
    expect(((await harness.behavior.callRpc("state", null)) as { help: unknown[] }).help).toEqual([]);
  });

  it("sends the agent on once when the button is pressed on two devices", async () => {
    const { harness, send } = await make();
    await harness.behavior.runCli(ask, { threadId: "thr_abcd1234" } as never);
    const { help } = (await harness.behavior.callRpc("state", null)) as { help: { id: string }[] };
    await Promise.all([1, 2].map(() => harness.behavior.callRpc("helpDone", { id: help[0]!.id })));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("opens the sites to sign in to as tabs, and in a window only when that is asked for", async () => {
    const { harness, chrome } = await make("agent", { sites: '{"work":["https://acme.test/login"]}' });
    const call = vi.fn(async () => ({ targetInfos: [] }));
    const cdp = await import("../cdp");
    vi.spyOn(cdp, "connectCdp").mockResolvedValue({ call, onEvent: () => undefined, onClose: () => undefined, close: () => undefined });
    expect((await harness.behavior.runCli(["open-sites", "--browser", "work"])).exitCode).toBe(0);
    expect(call).toHaveBeenCalledWith("Target.createTarget", { url: "https://acme.test/login", background: true });
    expect(chrome.restart).not.toHaveBeenCalled();
    await harness.behavior.runCli(["open-sites", "--browser", "work", "--without-port"]);
    expect(chrome.restart).toHaveBeenCalledWith(expect.objectContaining({ id: "work" }), "signin", ["https://acme.test/login"]);
  });

  it("does not open the sites while the user signs in in a window", async () => {
    const { harness, chrome } = await make("agent", { sites: '{"work":["https://acme.test/login"]}' });
    chrome.running.mockResolvedValue({ pid: 1, mode: "signin" as never });
    const result = await harness.behavior.runCli(["open-sites", "--browser", "work"]);
    expect(result.exitCode).not.toBe(0);
    expect(JSON.stringify(result)).toContain("restart --browser work");
  });

  it("speaks Russian when the setting says so", async () => {
    const { harness, send, callRpc } = await make("agent", { language: "ru" });
    await harness.behavior.runCli(ask, { threadId: "thr_abcd1234" } as never);
    const { help } = (await harness.behavior.callRpc("state", null)) as { help: { id: string }[] };
    await harness.behavior.callRpc("helpDone", { id: help[0]!.id });
    expect(JSON.stringify(callRpc.mock.calls)).toContain("Агенту нужна помощь");
    expect(JSON.stringify(send.mock.calls)).toContain("«Рабочий» всё сделано");
  });

  it("leaves a browser alone that agents use already", async () => {
    for (const [mode, times] of [["agent", 0], [null, 1]] as const) {
      const { harness, chrome } = await make(mode);
      await harness.behavior.callRpc("start", { browser: "work" });
      expect(chrome.restart).toHaveBeenCalledTimes(times);
    }
  });

  it("gives a link a tab in its browser, the same one again, and moves it to the other browser", async () => {
    const open: Record<number, string[]> = { 9333: [], 9334: [] };
    const cdp = await import("../cdp");
    vi.spyOn(cdp, "connectCdp").mockImplementation(async (port) => ({
      call: async (method, params = {}) => {
        const tabs = open[port]!;
        if (method === "Target.createTarget") return { targetId: (tabs.push(`${port}-${tabs.length + 1}`), tabs.at(-1)!) };
        if (method === "Target.closeTarget") tabs.splice(tabs.indexOf(params.targetId as string), 1);
        return { targetInfos: tabs.map((targetId) => ({ targetId })) };
      },
      onEvent: () => undefined,
      onClose: () => undefined,
      close: () => undefined,
    }));
    const { harness } = await make("agent", { links: '{"work":["github.com/acme"]}' });
    const link = { url: "https://github.com/acme/mono", threadId: "thr_abcd1234" };
    const was = await harness.behavior.callRpc("openLink", link);
    expect(was).toEqual({ browser: "work", tab: "9333-1" });
    expect(await harness.behavior.callRpc("openLink", { ...link, was })).toEqual(was);
    expect(await harness.behavior.callRpc("openLink", { url: "https://acme.test/", threadId: "thr_abcd1234" })).toEqual({ browser: "personal", tab: "9334-1" });
    const moved = await harness.behavior.callRpc("openLink", { ...link, was, browser: "personal" });
    expect(moved).toEqual({ browser: "personal", tab: "9334-2" });
    expect(open[9333]).toEqual([]);
    // The page still knows only the first tab.
    expect(await harness.behavior.callRpc("openLink", { ...link, was })).toEqual(moved);
    await harness.behavior.callRpc("closeLink", was);
    expect(open[9334]).toEqual(["9334-1"]);
    await expect(harness.behavior.callRpc("openLink", { ...link, url: "http://127.0.0.1:9333/json" })).rejects.toThrow();
  });

  it("takes back only the request of the thread that asks for it", async () => {
    const { harness } = await make();
    for (const threadId of ["thr_abcd1234", "thr_other123"]) await harness.behavior.runCli(ask, { threadId } as never);
    await harness.behavior.runCli(["withdraw", "--browser", "work"], { threadId: "thr_abcd1234" } as never);
    expect(((await harness.behavior.callRpc("state", null)) as { help: unknown[] }).help).toMatchObject([{ threadId: "thr_other123" }]);
  });

  it("lets the user take a request away without a word to the agent", async () => {
    const { harness, send } = await make();
    await harness.behavior.runCli(ask, { threadId: "thr_abcd1234" } as never);
    const { help } = (await harness.behavior.callRpc("state", null)) as { help: { id: string }[] };
    await harness.behavior.callRpc("helpDrop", { id: help[0]!.id });
    expect(((await harness.behavior.callRpc("state", null)) as { help: unknown[] }).help).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("forgets the request of an archived thread", async () => {
    const { harness } = await make();
    await harness.behavior.runCli(ask, { threadId: "thr_abcd1234" } as never);
    await harness.behavior.emitThreadEvent("thread.archived", { thread: makeThreadResponse({ id: "thr_abcd1234" }) });
    await vi.waitFor(async () => expect(((await harness.behavior.callRpc("state", null)) as { help: unknown[] }).help).toEqual([]));
  });
});
