import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildHelper, listen, requireForceTouch } from "../trackpad";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "force-click-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

async function program(body: string) {
  const path = join(folder, "stand-in");
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

describe("requireForceTouch", () => {
  const mac = (stdout: string) => requireForceTouch(async () => ({ stdout, stderr: "" }));
  it("stops before the build on a Mac without such a trackpad", async () => {
    await expect(mac("")).rejects.toMatchObject({ name: "NeedsConfigurationError" });
    await expect(mac('"Product" = "Mouse"\n"ForceSupported" = No')).rejects.toThrow("no Force Touch trackpad");
  });
  it("goes on with one, and when macOS does not tell", async () => {
    await expect(mac('"ForceSupported" = No\n"ForceSupported" = Yes')).resolves.toBeUndefined();
    await expect(requireForceTouch(() => Promise.reject(new Error("no ioreg")))).resolves.toBeUndefined();
  });
});

describe("listen", () => {
  it("passes on every second click and nothing else", async () => {
    const onForce = vi.fn();
    await expect(listen(await program("echo ready; echo force; echo other; echo force; exit 3"), onForce, new AbortController().signal)).rejects.toThrow("code 3");
    expect(onForce).toHaveBeenCalledTimes(2);
  });

  it("asks the user when macOS refuses, instead of trying again", async () => {
    await expect(listen(await program("echo denied"), () => {}, new AbortController().signal)).rejects.toMatchObject({ name: "NeedsConfigurationError", message: expect.stringContaining("listen to the keyboard") });
  });

  it("ends the helper with the plugin", async () => {
    const stop = new AbortController();
    const done = listen(await program("echo force; exec sleep 60"), () => stop.abort(), stop.signal);
    await expect(done).resolves.toBeUndefined();
  });
});

describe.runIf(process.platform === "darwin")("buildHelper", () => {
  it("builds the real helper once and clears old builds", async () => {
    await writeFile(join(folder, "force-click-old"), "");
    const path = await buildHelper(folder, new AbortController().signal);
    expect(await readdir(folder)).toEqual([path!.slice(folder.length + 1)]);
    // Built once, it starts without asking for a trackpad: a wireless one may connect later.
    const check = vi.fn(() => Promise.reject(new Error("no trackpad")));
    expect(await buildHelper(folder, new AbortController().signal, undefined, check)).toBe(path);
    expect(check).not.toHaveBeenCalled();
  }, 120_000);

  it("stops at once when the plugin is reloaded in the middle", async () => {
    const stop = new AbortController();
    const build = buildHelper(folder, stop.signal);
    setTimeout(() => stop.abort(), 100);
    await expect(build).resolves.toBeNull();
  }, 3_000);

  it("builds nothing without a trackpad", async () => {
    await expect(buildHelper(folder, new AbortController().signal, undefined, () => requireForceTouch(async () => ({ stdout: "" })))).rejects.toThrow("no Force Touch trackpad");
    expect(await readdir(folder)).toEqual([]);
  });

  it("does not try a build again that cannot succeed", async () => {
    await expect(buildHelper(folder, new AbortController().signal, "let x: Int = nothing")).rejects.toMatchObject({
      name: "NeedsConfigurationError",
      message: expect.stringContaining("nothing"),
    });
  }, 60_000);
});
