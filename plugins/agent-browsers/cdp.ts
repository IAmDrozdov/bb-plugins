// A small client for Chrome's DevTools protocol over one WebSocket.
export interface CdpEvent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}
export interface Cdp {
  call: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<Record<string, unknown>>;
  onEvent: (listener: (event: CdpEvent) => void) => void;
  onClose: (listener: () => void) => void;
  close: () => void;
}

const CALL_TIMEOUT_MS = 10_000;
export const TAB_CLOSED = "The tab has closed";

export async function connectCdp(port: number): Promise<Cdp> {
  const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(3_000) })).json()) as { webSocketDebuggerUrl: string };
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("Chrome did not accept the connection"));
  });
  let last = 0;
  const waiting = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void; timer: NodeJS.Timeout; sessionId?: string }>();
  const listeners: ((event: CdpEvent) => void)[] = [];
  const closers: (() => void)[] = [];
  const drop = (reason: string, gone: (sessionId?: string) => boolean) => {
    for (const [id, call] of waiting)
      if (gone(call.sessionId)) {
        waiting.delete(id);
        clearTimeout(call.timer);
        call.reject(new Error(reason));
      }
  };
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data)) as { id?: number; result?: Record<string, unknown>; error?: { message: string } } & CdpEvent;
    if (message.id === undefined) {
      // Chrome never answers a call to a tab that has closed meanwhile.
      if (message.method === "Target.detachedFromTarget") drop(TAB_CLOSED, (sessionId) => sessionId === message.params.sessionId);
      return listeners.forEach((listener) => listener(message));
    }
    const call = waiting.get(message.id);
    if (call === undefined) return;
    waiting.delete(message.id);
    clearTimeout(call.timer);
    if (message.error === undefined) call.resolve(message.result ?? {});
    else call.reject(new Error(message.error.message));
  };
  socket.onclose = () => {
    drop("Chrome closed the connection", () => true);
    closers.forEach((closer) => closer());
  };
  return {
    call: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        if (socket.readyState !== WebSocket.OPEN) return reject(new Error("Chrome closed the connection"));
        const id = ++last;
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error(`${method} took too long`));
        }, CALL_TIMEOUT_MS);
        waiting.set(id, { resolve, reject, timer, sessionId });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      }),
    onEvent: (listener) => void listeners.push(listener),
    onClose: (listener) => void closers.push(listener),
    close: () => socket.close(),
  };
}
