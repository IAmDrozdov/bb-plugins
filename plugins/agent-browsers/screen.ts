// One viewer of one browser: the live picture of a tab goes out, taps and typing come in.
import { addressOf } from "./browsers";
import { TAB_CLOSED, type Cdp } from "./cdp";
import type { ScreenInput, ScreenMessage, Tab } from "./protocol";

interface Target {
  targetId: string;
  type: string;
  title: string;
  url: string;
  openerId?: string;
}

const KEY_CODES = { Enter: 13, Backspace: 8, Tab: 9, Escape: 27, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39 } as const;
/** Up to this many characters go in key by key: a code of six boxes moves on after each key. */
const BY_KEY_LIMIT = 64;
const TICK_MS = 700;
/** A key that never agrees: a passkey request fails at once, and the page offers another way. */
const NO_PASSKEY = { protocol: "ctap2", transport: "internal", hasUserVerification: true, isUserVerified: false, automaticPresenceSimulation: true };

export async function openScreen(cdp: Cdp, send: (message: ScreenMessage) => void, wanted: string | null = null) {
  const targets = new Map<string, Target>();
  let current: string | null = null;
  let session: string | null = null;
  let size: { width: number; height: number } | null = null;
  /** Chrome waits for this answer before it draws the next picture. */
  let owed: (() => void) | null = null;
  /** Something happened since the last picture. */
  let stale = false;
  let closed = false;
  /** A dialog is open, or was during the current step: Chrome answers a click only after it, however long it is read. */
  let dialog: "open" | "was" | null = null;
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = (work: () => Promise<unknown>): Promise<void> => {
    turn = turn.then(work).catch((error: unknown) => {
      // A sign-in window that closes by itself is no error.
      const gone = error instanceof Error && (error.message === TAB_CLOSED || /^(Session with given id|No target with given id)/.test(error.message));
      if (!closed && !gone && dialog === null) send({ t: "error", message: error instanceof Error ? error.message : String(error) });
    }).then(() => {
      if (dialog === "was") dialog = null;
    });
    return turn as Promise<void>;
  };
  const page = (method: string, params: Record<string, unknown> = {}) => (session === null ? Promise.resolve<Record<string, unknown>>({}) : cdp.call(method, params, session));

  const tabs = (): Tab[] => [...targets.values()].map(({ targetId, title, url }) => ({ id: targetId, title: title || url, url }));
  const sendTabs = () => send({ t: "tabs", tabs: tabs(), current });

  async function fit(): Promise<void> {
    if (size === null) await page("Emulation.clearDeviceMetricsOverride");
    else await page("Emulation.setDeviceMetricsOverride", { ...size, deviceScaleFactor: 0, mobile: false });
  }

  /** The asked tab; the one on the screen when that is gone, as a sign-in window may be by now; then any other. */
  const pick = (id: string | null): string | null => [id, current].find((one) => one !== null && targets.has(one)) ?? [...targets.keys()].at(-1) ?? null;

  async function show(id: string | null): Promise<void> {
    if (pick(id) === current && session !== null) return;
    // Leaving a tab takes the size back too: it belongs to the session.
    if (session !== null) await cdp.call("Target.detachFromTarget", { sessionId: session }).catch(() => undefined);
    session = null;
    owed = null;
    current = pick(id);
    sendTabs();
    dialog = null;
    send({ t: "dialog", message: null });
    if (current === null) return;
    session = (await cdp.call("Target.attachToTarget", { targetId: current, flatten: true })).sessionId as string;
    await page("Page.enable");
    // Otherwise macOS asks for a fingerprint in a window of its own, which the viewer cannot see, and the page waits.
    await page("WebAuthn.enable");
    await page("WebAuthn.addVirtualAuthenticator", { options: NO_PASSKEY });
    await page("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (size !== null) await fit();
    // A tab behind another one is not drawn. This does not bring Chrome itself to the front.
    await page("Page.bringToFront");
    await page("Page.startScreencast", { format: "jpeg", quality: 65, maxWidth: 1_600, maxHeight: 1_600 });
    stale = true;
  }

  function learn(target: Target): void {
    if (target.type !== "page" || target.url.startsWith("devtools://")) return;
    const before = targets.get(target.targetId);
    targets.set(target.targetId, target);
    if (before?.title !== target.title || before.url !== target.url) sendTabs();
    // A sign-in window opened by the tab on the screen takes the screen.
    if (before === undefined && target.openerId !== undefined && target.openerId === current) void inTurn(() => show(target.targetId));
  }
  /** A picture asked for, because Chrome sends one only when the page paints: a still page may never do that. */
  async function still(): Promise<void> {
    stale = false;
    const [{ data }, { cssLayoutViewport }] = await Promise.all([page("Page.captureScreenshot", { format: "jpeg", quality: 65 }), page("Page.getLayoutMetrics")]);
    const { clientWidth, clientHeight } = (cssLayoutViewport ?? {}) as { clientWidth?: number; clientHeight?: number };
    if (typeof data === "string" && clientWidth && clientHeight) send({ t: "frame", data, width: clientWidth, height: clientHeight });
  }
  const tick = setInterval(() => {
    if (stale && session !== null) void inTurn(still);
    // Chrome tells when a tab goes to another address, but not when its title comes after that.
    cdp.call("Target.getTargets").then(
      ({ targetInfos }) => {
        if (!closed) for (const target of (targetInfos as Target[] | undefined) ?? []) if (targets.has(target.targetId)) learn(target);
      },
      () => undefined,
    );
  }, TICK_MS);

  cdp.onEvent(({ method, params, sessionId }) => {
    if (closed) return;
    if (method === "Target.targetCreated" || method === "Target.targetInfoChanged") learn(params.targetInfo as Target);
    else if (method === "Target.targetDestroyed") {
      const gone = targets.get(params.targetId as string);
      if (gone === undefined) return;
      targets.delete(gone.targetId);
      if (gone.targetId !== current) return sendTabs();
      session = null;
      void inTurn(() => show(gone.openerId ?? null));
    } else if (sessionId !== undefined && sessionId === session) {
      if (method === "Page.screencastFrame") {
        const { data, metadata, sessionId: frame } = params as { data: string; metadata: { deviceWidth: number; deviceHeight: number }; sessionId: number };
        owed = () => void page("Page.screencastFrameAck", { sessionId: frame }).catch(() => undefined);
        stale = false;
        send({ t: "frame", data, width: metadata.deviceWidth, height: metadata.deviceHeight });
      } else if (method === "Page.loadEventFired") stale = true;
      else if (method === "Page.javascriptDialogOpening") {
        dialog = "open";
        send({ t: "dialog", message: String(params.message ?? "") });
      } else if (method === "Page.javascriptDialogClosed") {
        dialog = "was";
        send({ t: "dialog", message: null });
      }
    }
  });

  const mouse = (type: string, x: number, y: number, more: Record<string, unknown> = {}) => page("Input.dispatchMouseEvent", { type, x, y, ...more });
  const left = { button: "left", clickCount: 1 };
  async function key(name: keyof typeof KEY_CODES): Promise<void> {
    const common = { key: name, code: name, windowsVirtualKeyCode: KEY_CODES[name] };
    await page("Input.dispatchKeyEvent", { type: name === "Enter" ? "keyDown" : "rawKeyDown", ...common, ...(name === "Enter" ? { text: "\r" } : {}) });
    await page("Input.dispatchKeyEvent", { type: "keyUp", ...common });
  }
  async function type(text: string): Promise<void> {
    const characters = [...text];
    if (characters.length > BY_KEY_LIMIT) return void (await page("Input.insertText", { text }));
    for (const character of characters) {
      await page("Input.dispatchKeyEvent", { type: "keyDown", key: character, text: character, unmodifiedText: character });
      await page("Input.dispatchKeyEvent", { type: "keyUp", key: character });
    }
  }

  async function act(input: ScreenInput): Promise<void> {
    switch (input.t) {
      case "size":
        size = input.size;
        return await fit();
      case "tap":
        await mouse("mouseMoved", input.x, input.y);
        await mouse("mousePressed", input.x, input.y, left);
        return void (await mouse("mouseReleased", input.x, input.y, left));
      case "down":
        await mouse("mouseMoved", input.x, input.y);
        return void (await mouse("mousePressed", input.x, input.y, left));
      case "move":
        return void (await mouse("mouseMoved", input.x, input.y, { button: "left", buttons: 1 }));
      case "up":
        return void (await mouse("mouseReleased", input.x, input.y, left));
      case "wheel":
        return void (await mouse("mouseWheel", input.x, input.y, { deltaX: input.dx, deltaY: input.dy }));
      case "type":
        for (let left = input.erase; left > 0; left--) await key("Backspace");
        return await type(input.text);
      case "key":
        return await key(input.key);
      case "go": {
        const url = addressOf(input.url);
        if (url === null) throw new Error("Это не похоже на адрес сайта");
        return void (await page("Page.navigate", { url }));
      }
      case "back":
        return void (await page("Runtime.evaluate", { expression: "history.back()" }));
      case "reload":
        return void (await page("Page.reload"));
      case "new": {
        const { targetId } = (await cdp.call("Target.createTarget", { url: "about:blank", background: true })) as { targetId: string };
        targets.set(targetId, targets.get(targetId) ?? { targetId, type: "page", title: "", url: "about:blank" });
        return await show(targetId);
      }
      case "show":
        return await show(input.tab);
      case "close":
        if (targets.has(input.tab)) await cdp.call("Target.closeTarget", { targetId: input.tab });
        return;
      case "dialog":
        return void (await page("Page.handleJavaScriptDialog", { accept: input.accept }));
    }
  }

  cdp.onClose(() => clearInterval(tick));
  await cdp.call("Target.setDiscoverTargets", { discover: true });
  await inTurn(() => show(wanted));

  return {
    input(message: ScreenInput): Promise<void> {
      if (message.t === "shown") {
        owed?.();
        owed = null;
        return Promise.resolve();
      }
      // An open dialog holds the page, and with it everything in the queue.
      if (message.t === "dialog") return act(message).catch(() => undefined);
      return inTurn(async () => {
        await act(message);
        stale = true;
      });
    },
    close(): void {
      closed = true;
      clearInterval(tick);
      cdp.close();
    },
  };
}
export type Screen = Awaited<ReturnType<typeof openScreen>>;
