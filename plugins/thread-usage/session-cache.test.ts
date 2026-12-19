import { expect, test, vi } from "vitest";
import { mkdtemp, writeFile, appendFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cachedSession } from "./session-cache";

test("only complete, unchanged journal reads with the same boundary are reused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bb-usage-"));
  const file = join(dir, "a");
  try {
    await writeFile(file, "one");
    const controller = new AbortController();
    const read = vi.fn(async () => ({ calls: [], partial: false }));
    const load = (since = 0) => cachedSession(file, "codex", "session", since, read, controller.signal);
    await load(); await load();
    expect(read).toHaveBeenCalledTimes(1);
    await appendFile(file, "more"); await load();
    await writeFile(file, "two"); await load();
    await writeFile(join(dir, "b"), "two"); await rename(join(dir, "b"), file); await load();
    await load(1);
    expect(read).toHaveBeenCalledTimes(5);
    read.mockResolvedValueOnce({ calls: [], partial: true });
    await load(2); await load(2);
    expect(read).toHaveBeenCalledTimes(7);
    controller.abort();
    await expect(load(2)).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
