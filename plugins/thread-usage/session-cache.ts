import { stat } from "node:fs/promises";
import type { parseSession } from "./sessions";

type Parsed = Awaited<ReturnType<typeof parseSession>>;
const cache = new Map<string, { version: string; data: Parsed }>();
const maxCalls = 12_000;
let calls = 0;

// The host cache contains only counters, never transcript text. A replacement,
// append, truncation or in-place rewrite invalidates even a same-size file.
async function fingerprint(path: string) {
  const s = await stat(path, { bigint: true });
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
}

export async function cachedSession(
  path: string, provider: string, id: string, since: number,
  read: () => Promise<Parsed>, signal: AbortSignal,
): Promise<Parsed> {
  const key = JSON.stringify([provider, path, id, since]);
  const version = await fingerprint(path);
  signal.throwIfAborted();
  const hit = cache.get(key);
  if (hit?.version === version) {
    cache.delete(key);
    cache.set(key, hit);
    return hit.data;
  }
  const data = await read();
  if (data.partial || data.calls.length > maxCalls || version !== await fingerprint(path)) return data;
  signal.throwIfAborted();
  calls -= cache.get(key)?.data.calls.length ?? 0;
  cache.delete(key);
  cache.set(key, { version, data });
  calls += data.calls.length;
  while (calls > maxCalls || cache.size > 128) {
    const oldest = cache.keys().next().value!;
    calls -= cache.get(oldest)!.data.calls.length;
    cache.delete(oldest);
  }
  return data;
}
