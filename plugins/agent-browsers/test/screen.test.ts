import { describe, expect, it } from "vitest";
import type { Cdp, CdpEvent } from "../cdp";
import { inputSchema, type ScreenMessage } from "../protocol";
import { openScreen } from "../screen";
import { createViewers, type Viewer } from "../viewers";

function fakeChrome(pages: { targetId: string; url: string; openerId?: string }[]) {
  const calls: { method: string; params: Record<string, unknown>; sessionId?: string }[] = [];
  let listener: (event: CdpEvent) => void = () => undefined;
  const event = (method: string, params: Record<string, unknown>, sessionId?: string) => listener({ method, params, sessionId });
  const add = (page: { targetId: string; url: string; openerId?: string }) => event("Target.targetCreated", { targetInfo: { type: "page", title: "", ...page } });
  const cdp: Cdp = {
    async call(method, params = {}, sessionId) {
      calls.push({ method, params, sessionId });
      if (method === "Target.setDiscoverTargets") pages.forEach(add);
      return method === "Target.attachToTarget" ? { sessionId: `s-${params.targetId as string}` } : {};
    },
    onEvent: (next) => void (listener = next),
    onClose: () => undefined,
    close: () => undefined,
  };
  return { cdp, calls, event, add, named: (method: string) => calls.filter((call) => call.method === method) };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("the screen", () => {
  it("shows the wanted tab, moves to a sign-in window it opens and comes back when that closes", async () => {
    const chrome = fakeChrome([{ targetId: "app", url: "https://acme.test/" }, { targetId: "mail", url: "https://mail.test/" }]);
    const out: ScreenMessage[] = [];
    await openScreen(chrome.cdp, (message) => out.push(message), { wanted: "app" });
    const current = () => out.filter((message) => message.t === "tabs").at(-1)?.current;
    expect(current()).toBe("app");
    chrome.add({ targetId: "popup", url: "https://id.test/", openerId: "app" });
    await settle();
    expect(current()).toBe("popup");
    chrome.event("Target.targetDestroyed", { targetId: "popup" });
    await settle();
    expect(current()).toBe("app");
    expect(chrome.named("Page.startScreencast").map((call) => call.sessionId)).toEqual(["s-app", "s-popup", "s-app"]);
  });

  it("stays on the tab when the sign-in window closes before the screen gets to it", async () => {
    const chrome = fakeChrome([{ targetId: "app", url: "https://acme.test/" }]);
    const out: ScreenMessage[] = [];
    await openScreen(chrome.cdp, (message) => out.push(message));
    chrome.add({ targetId: "popup", url: "https://id.test/", openerId: "app" });
    chrome.event("Target.targetDestroyed", { targetId: "popup" });
    await settle();
    expect(out.filter((message) => message.t === "tabs").at(-1)).toMatchObject({ current: "app", tabs: [{ id: "app" }] });
  });

  it("does not jump to a tab that an agent opens elsewhere", async () => {
    const chrome = fakeChrome([{ targetId: "app", url: "https://acme.test/" }]);
    const out: ScreenMessage[] = [];
    await openScreen(chrome.cdp, (message) => out.push(message));
    chrome.add({ targetId: "agent", url: "https://other.test/" });
    await settle();
    expect(out.filter((message) => message.t === "tabs").at(-1)).toMatchObject({ current: "app", tabs: [{ id: "app" }, { id: "agent" }] });
  });

  it("asks for the next picture only when the last one is on the screen", async () => {
    const chrome = fakeChrome([{ targetId: "app", url: "https://acme.test/" }]);
    const screen = await openScreen(chrome.cdp, () => undefined);
    const frame = (data: string, sessionId: number) => chrome.event("Page.screencastFrame", { data, metadata: { deviceWidth: 390, deviceHeight: 640 }, sessionId }, "s-app");
    frame("before", 4);
    await screen.input({ t: "shown" });
    chrome.calls.length = 0;
    frame("x", 5);
    expect(chrome.named("Page.screencastFrameAck")).toHaveLength(0);
    await screen.input({ t: "shown" });
    await screen.input({ t: "shown" });
    expect(chrome.named("Page.screencastFrameAck").map((call) => call.params)).toEqual([{ sessionId: 5 }]);
  });

  it("joins the turns of the wheel that wait for the page, and none across a click", async () => {
    const chrome = fakeChrome([{ targetId: "app", url: "https://acme.test/" }]);
    const screen = await openScreen(chrome.cdp, () => undefined);
    const wheel = (dy: number) => screen.input({ t: "wheel", x: 1, y: 1, dx: 0, dy });
    await Promise.all([wheel(1), wheel(2), wheel(3), screen.input({ t: "tap", x: 1, y: 1 }), wheel(4)]);
    await settle();
    expect(chrome.named("Input.dispatchMouseEvent").map(({ params }) => params.deltaY ?? params.type)).toEqual([6, "mouseMoved", "mousePressed", "mouseReleased", 4]);
  });

  /** Two screens of one browser, each with a connection of its own. */
  function two() {
    const viewers = createViewers();
    const known: Viewer[] = [];
    const watched = { ...viewers, join: (viewer: Viewer) => (known.push(viewer), viewers.join(viewer)) };
    const open = async () => {
      const chrome = fakeChrome([{ targetId: "app", url: "https://acme.test/" }]);
      const out: ScreenMessage[] = [];
      const index = known.length;
      const screen = await openScreen(chrome.cdp, (message) => out.push(message), { viewers: watched });
      const has = () => !known[index]!.at().away && chrome.named("Target.attachToTarget").length > chrome.named("Target.detachFromTarget").length;
      return { chrome, out, screen, has };
    };
    return { open };
  }

  it("gives the tab to the last viewer who asked, and back when that one leaves", async () => {
    const { open } = two();
    const first = await open();
    const second = await open();
    expect([first.has(), second.has()]).toEqual([false, true]);
    expect(first.out.at(-1)).toEqual({ t: "taken" });
    // A window that the page opens belongs to the viewer who has it.
    first.chrome.add({ targetId: "popup", url: "https://id.test/", openerId: "app" });
    await settle();
    expect(first.has()).toBe(false);
    await first.screen.input({ t: "show", tab: "app" });
    expect([first.has(), second.has()]).toEqual([true, false]);
    await first.screen.close();
    expect(second.has()).toBe(true);
  });

  it("leaves the tab with one viewer when two open at the same moment", async () => {
    const { open } = two();
    const both = await Promise.all([open(), open()]);
    await settle();
    expect(both.map(({ has }) => has()).filter(Boolean)).toHaveLength(1);
    await both.find(({ has }) => has())!.screen.close();
    expect(both.map(({ has }) => has()).filter(Boolean)).toHaveLength(1);
  });

  it("does not take the tab once its viewer has left", async () => {
    const { open } = two();
    const first = await open();
    const call = first.chrome.cdp.call;
    let release = () => {};
    first.chrome.cdp.call = (method, params, sessionId) => (params?.type === "mouseReleased" ? new Promise((resolve) => (release = () => resolve({}))) : call(method, params, sessionId));
    void first.screen.input({ t: "tap", x: 1, y: 1 });
    await settle();
    const second = await open();
    void first.screen.input({ t: "show", tab: "app" });
    await first.screen.close();
    release();
    await settle();
    expect(second.has()).toBe(true);
  });

  it("closes its connection when Chrome does not answer at the start", async () => {
    const chrome = fakeChrome([]);
    let ended = 0;
    chrome.cdp.close = () => void ended++;
    chrome.cdp.call = () => Promise.reject(new Error("took too long"));
    await expect(openScreen(chrome.cdp, () => undefined)).rejects.toThrow("took too long");
    expect(ended).toBe(1);
  });

  it("stays with the one tab it was given, and shows nothing when that is gone", async () => {
    const chrome = fakeChrome([{ targetId: "link", url: "https://acme.test/" }, { targetId: "mail", url: "https://mail.test/" }]);
    const out: ScreenMessage[] = [];
    await openScreen(chrome.cdp, (message) => out.push(message), { wanted: "link", only: true });
    const current = () => out.filter((message) => message.t === "tabs").at(-1)?.current;
    expect(current()).toBe("link");
    chrome.event("Target.targetDestroyed", { targetId: "link" });
    await settle();
    expect(current()).toBeNull();
  });

  it("types a code key by key and a long text at once", async () => {
    const chrome = fakeChrome([{ targetId: "app", url: "https://acme.test/" }]);
    const screen = await openScreen(chrome.cdp, () => undefined);
    await screen.input({ t: "type", erase: 1, text: "123" });
    expect(chrome.named("Input.dispatchKeyEvent").filter((call) => call.params.type !== "keyUp").map((call) => call.params.key)).toEqual(["Backspace", "1", "2", "3"]);
    await screen.input({ t: "type", erase: 0, text: "a".repeat(100) });
    expect(chrome.named("Input.insertText")).toHaveLength(1);
  });

  it("answers a dialog while a click still waits for it", async () => {
    const chrome = fakeChrome([{ targetId: "app", url: "https://acme.test/" }]);
    const plain = chrome.cdp.call;
    let release = () => {};
    chrome.cdp.call = (method, params, sessionId) => {
      const reply = plain(method, params, sessionId);
      if (method === "Page.handleJavaScriptDialog") release();
      return params?.type === "mouseReleased" ? new Promise((resolve) => (release = () => resolve({}))) : reply;
    };
    const screen = await openScreen(chrome.cdp, () => undefined);
    const click = screen.input({ t: "tap", x: 1, y: 1 });
    await settle();
    await screen.input({ t: "dialog", accept: true });
    await click;
    expect(chrome.named("Page.handleJavaScriptDialog")).toHaveLength(1);
  });

  it("says nothing of a click that ran out of time while its dialog was read", async () => {
    const chrome = fakeChrome([{ targetId: "app", url: "https://acme.test/" }]);
    const call = chrome.cdp.call;
    chrome.cdp.call = async (method, params, sessionId) => {
      if (params?.type !== "mouseReleased") return call(method, params, sessionId);
      chrome.event("Page.javascriptDialogOpening", { message: "Sure?" }, "s-app");
      throw new Error("Input.dispatchMouseEvent took too long");
    };
    const out: ScreenMessage[] = [];
    const screen = await openScreen(chrome.cdp, (message) => out.push(message));
    await screen.input({ t: "tap", x: 1, y: 1 });
    expect(out.filter((message) => message.t === "error")).toEqual([]);
    chrome.event("Page.javascriptDialogClosed", {}, "s-app");
    await screen.input({ t: "go", url: "nonsense" });
    await screen.input({ t: "go", url: "nonsense" });
    expect(out.filter((message) => message.t === "error").length).toBeGreaterThan(0);
  });

  it("takes only messages it knows", () => {
    expect(inputSchema.safeParse({ t: "tap", x: 1, y: 2 }).success).toBe(true);
    for (const bad of [{ t: "eval", text: "1" }, { t: "tap", x: "1", y: 2 }, { t: "key", key: "F12" }, null]) expect(inputSchema.safeParse(bad).success).toBe(false);
  });
});
