import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { connectCdp, TAB_CLOSED } from "../cdp";

afterEach(() => vi.unstubAllGlobals());

it("ends the calls to a tab that closes, and only those", async () => {
  let socket: { onmessage?: (event: { data: string }) => void; sent: string[] };
  class FakeSocket {
    static OPEN = 1;
    readyState = 1;
    sent: string[] = [];
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    constructor() {
      socket = this;
      queueMicrotask(() => this.onopen?.());
    }
    send(text: string) {
      this.sent.push(text);
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  const server = createServer((_request, response) => response.end('{"webSocketDebuggerUrl":"ws://x"}'));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const cdp = await connectCdp((server.address() as AddressInfo).port);
  server.close();
  const gone = cdp.call("Page.enable", {}, "s1");
  const stays = cdp.call("Page.enable", {}, "s2");
  socket!.onmessage!({ data: '{"method":"Target.detachedFromTarget","params":{"sessionId":"s1"}}' });
  await expect(gone).rejects.toThrow(TAB_CLOSED);
  socket!.onmessage!({ data: '{"id":2,"result":{"ok":1}}' });
  expect(await stays).toEqual({ ok: 1 });
});
