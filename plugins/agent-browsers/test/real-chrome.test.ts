// Runs only when asked: REAL_CHROME=1 npx vitest run test/real-chrome. Two browsers without a window on throwaway profiles.
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Browser } from "../browsers";
import { connectCdp, type Cdp } from "../cdp";
import { createChrome, realMachine } from "../chrome";
import type { ScreenMessage } from "../protocol";
import { openScreen, type Screen } from "../screen";
import { createViewers, type Viewers } from "../viewers";

const work: Browser = { id: "work", name: "Work", port: 19333, color: -1 };
const personal: Browser = { id: "personal", name: "Personal", port: 19334, color: -1 };
const html = (body: string) => `<!doctype html><meta name="viewport" content="width=device-width"><style>button,input{display:block;width:90%;height:50px;margin:10px}</style>${body}`;

describe.skipIf(!process.env.REAL_CHROME)("on a real Chrome", () => {
  let dataDir: string;
  let site: string;
  let account: string;
  const servers: Server[] = [];
  const chrome = () => createChrome(realMachine(dataDir));
  const listen = async (host: string, handler: RequestListener) => {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, host, resolve));
    return `http://${host}:${(server.address() as AddressInfo).port}`;
  };

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "agent-browsers-real-"));
    account = await listen("localhost", (request, response) => {
      const url = new URL(request.url!, "http://x");
      response.setHeader("content-type", "text/html");
      if (url.pathname === "/in") response.setHeader("Set-Cookie", "sid=me; Max-Age=86400; HttpOnly");
      const known = url.pathname === "/in" || /sid=me/.test(request.headers.cookie ?? "");
      if (!known) return response.end(html(`<title>Password</title><form action="/in"><input name="p" id="p" type="password"><button>Next</button></form>`));
      response.end(html(`<title>Known</title><script>if (opener) location = "${site}/back"</script>`));
    });
    site = await listen("127.0.0.1", (request, response) => {
      response.setHeader("content-type", "text/html");
      if (request.url === "/back") response.setHeader("Set-Cookie", "app=me; Max-Age=86400; HttpOnly");
      if (request.url === "/back") return response.end("<script>opener.location.reload(); close()</script>");
      const name = /app=(\w+)/.exec(request.headers.cookie ?? "")?.[1] ?? "nobody";
      response.end(html(`<title>${name}</title><button id="g" onclick="open('${account}/','x','width=400,height=500')">Sign in</button><button id="h">Hold</button><button id="d" onclick="document.title=confirm('Sure?')?'yes':'no'">Ask</button>
        <script>let t; h.onmousedown = () => t = Date.now(); h.onmouseup = (e) => document.title = "held " + (Date.now() - t > 400 && e.isTrusted)</script>`));
    });
    await Promise.all([chrome().ensure(work), chrome().ensure(personal)]);
  }, 40_000);
  afterAll(async () => {
    for (const browser of [work, personal]) {
      const now = await chrome().running(browser);
      if (now !== null) process.kill(now.pid, "SIGTERM");
    }
    servers.forEach((server) => server.close());
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 20_000);

  async function look(browser: Browser, { wanted, viewers, width = 390 }: { wanted?: string; viewers?: Viewers; width?: number } = {}) {
    const cdp = await connectCdp(browser.port);
    const out: ScreenMessage[] = [];
    let screen: Screen | null = null;
    screen = await openScreen(cdp, (message) => {
      out.push(message);
      if (message.t === "frame") void screen?.input({ t: "shown" });
    }, { wanted, viewers });
    await screen.input({ t: "size", size: { width, height: 640, scale: 2 } });
    const tabs = () => out.filter((message) => message.t === "tabs").at(-1)!;
    const title = () => tabs().tabs.find(({ id }) => id === tabs().current)?.title;
    return { screen, out, title, frames: () => out.filter((message) => message.t === "frame") };
  }
  const go = async (view: Awaited<ReturnType<typeof look>>, url: string, title: string) => {
    await view.screen.input({ t: "go", url });
    await vi.waitFor(() => expect(view.title()).toBe(title), 5_000);
    await new Promise((resolve) => setTimeout(resolve, 300));
  };

  it("signs in from a phone-sized view, once for the account and never again for the site", async () => {
    const view = await look(work);
    await go(view, `${account}/`, "Password");
    await vi.waitFor(() => expect(view.frames().at(-1)).toMatchObject({ width: 390 }), 5_000);
    await view.screen.input({ t: "tap", x: 100, y: 40 });
    await view.screen.input({ t: "type", erase: 0, text: "пароль 123" });
    await view.screen.input({ t: "key", key: "Enter" });
    await vi.waitFor(() => expect(view.title()).toBe("Known"), 5_000);
    await go(view, `${site}/`, "nobody");
    await view.screen.input({ t: "tap", x: 100, y: 40 });
    await vi.waitFor(() => expect(view.title()).toBe("me"), 5_000);
    await view.screen.close();
  }, 30_000);

  it("sends a resting page in the density of the viewer's screen", async () => {
    const view = await look(work);
    await go(view, `${account}/`, "Known");
    await vi.waitFor(() => expect(view.frames().at(-1)).toMatchObject({ type: "png", width: 390, height: 640 }), 5_000);
    const png = Buffer.from((view.frames().at(-1) as { data: string }).data, "base64");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([780, 1280]);
    await view.screen.close();
  }, 20_000);

  it("gives the page the size of the screen that has it, and the old size when that screen leaves", async () => {
    const viewers = createViewers();
    const wide = await look(work, { viewers, width: 700 });
    await go(wide, `${account}/`, "Known");
    const tab = (wide.out.filter((message) => message.t === "tabs").at(-1) as { current: string }).current;
    await vi.waitFor(() => expect(wide.frames().at(-1)).toMatchObject({ type: "png", width: 700 }), 5_000);
    const narrow = await look(work, { viewers, wanted: tab });
    await vi.waitFor(() => expect(narrow.frames().at(-1)).toMatchObject({ type: "png", width: 390 }), 5_000);
    expect(wide.out.at(-1)).toEqual({ t: "taken" });
    wide.out.length = 0;
    await narrow.screen.close();
    await vi.waitFor(() => expect(wide.frames().at(-1)).toMatchObject({ type: "png", width: 700 }), 5_000);
    // What the page itself says: its size is back too, not only the picture's.
    const cdp = await connectCdp(work.port);
    const { sessionId } = (await cdp.call("Target.attachToTarget", { targetId: tab, flatten: true })) as { sessionId: string };
    expect(await cdp.call("Runtime.evaluate", { expression: "innerWidth", returnByValue: true }, sessionId)).toMatchObject({ result: { value: 700 } });
    cdp.close();
    await wide.screen.close();
  }, 20_000);

  it("holds a button down and answers a dialog", async () => {
    const view = await look(personal);
    await go(view, `${site}/`, "nobody");
    await view.screen.input({ t: "down", x: 100, y: 100 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await view.screen.input({ t: "up", x: 100, y: 100 });
    await vi.waitFor(() => expect(view.title()).toBe("held true"), 5_000);
    const click = view.screen.input({ t: "tap", x: 100, y: 160 });
    await vi.waitFor(() => expect(view.out.filter((message) => message.t === "dialog").at(-1)).toMatchObject({ message: "Sure?" }), 5_000);
    await view.screen.input({ t: "dialog", accept: true });
    await click;
    await vi.waitFor(() => expect(view.title()).toBe("yes"), 5_000);
    await view.screen.close();
  }, 30_000);

  it("keeps the sign-in over a restart, and the two browsers apart", async () => {
    await chrome().restart(work, "agent");
    const [first, second] = await Promise.all([look(work), look(personal)]);
    await go(first, `${site}/`, "me");
    await go(second, `${site}/`, "nobody");
    await Promise.all([first.screen.close(), second.screen.close()]);
  }, 40_000);

  it("refuses a passkey at once and lets no site store one", async () => {
    const port = new URL(account).port;
    const view = await look(work);
    await go(view, `http://localhost:${port}/`, "Known");
    const cdp = await connectCdp(work.port);
    const { targetInfos } = (await cdp.call("Target.getTargets")) as { targetInfos: { targetId: string; url: string }[] };
    const { sessionId } = (await cdp.call("Target.attachToTarget", { targetId: targetInfos.find(({ url }) => url.includes(`:${port}`))!.targetId, flatten: true })) as { sessionId: string };
    const ask = async (code: string) => {
      const expression = `(async () => { const from = Date.now(); try { await navigator.credentials.${code}; return "done" } catch (error) { return error.name + (Date.now() - from < 2000 ? " at once" : " late") } })()`;
      return ((await cdp.call("Runtime.evaluate", { expression, awaitPromise: true, userGesture: true, returnByValue: true }, sessionId)) as { result: { value: string } }).result.value;
    };
    const create = (verification: string) => `create({ publicKey: { rp: { id: "localhost", name: "x" }, user: { id: new Uint8Array(8), name: "u", displayName: "u" }, challenge: new Uint8Array(16), pubKeyCredParams: [{ type: "public-key", alg: -7 }], timeout: 5000, authenticatorSelection: { userVerification: "${verification}" } } })`;
    expect(await ask(`get({ publicKey: { challenge: new Uint8Array(16), rpId: "localhost", timeout: 5000 } })`)).toBe("NotAllowedError at once");
    expect(await ask(create("required"))).toBe("NotAllowedError at once");
    expect(await ask(create("preferred"))).toBe("NotAllowedError at once");
    expect(await ask(create("discouraged"))).toBe("NotAllowedError at once");
    cdp.close();
    await view.screen.close();
  }, 30_000);
});
