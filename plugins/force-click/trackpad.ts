// Builds the helper once, runs it and passes on what it says.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { HELPER_SOURCE } from "./helper";

const run = promisify(execFile);
const PREFIX = "force-click-";
const BUILD_TIMEOUT_MS = 120_000;

/** What only the user can fix; bb shows the text and stops trying again until the next load. */
const needsUser = (message: string) => Object.assign(new Error(message), { name: "NeedsConfigurationError" });

/** Before the first build only: a trackpad may connect after bb starts. When macOS does not tell, the helper is tried. */
export async function requireForceTouch(list: () => Promise<{ stdout: string }> = () => run("/usr/sbin/ioreg", ["-r", "-c", "AppleMultitouchDevice", "-d", "1"])): Promise<void> {
  const devices = await list().then(({ stdout }) => stdout, () => null);
  if (devices !== null && !/"ForceSupported" = Yes/.test(devices))
    throw needsUser("This Mac has no Force Touch trackpad. Connect one and run `bb plugin reload force-click`, or turn the plugin off: `bb plugin disable force-click`.");
}

/** Null when the signal stopped it: bb waits only seconds for a plugin to end, a build can take longer. */
export async function buildHelper(folder: string, signal: AbortSignal, source = HELPER_SOURCE, check: () => Promise<void> = requireForceTouch): Promise<string | null> {
  const name = PREFIX + createHash("sha256").update(source).digest("hex").slice(0, 12);
  const program = join(folder, name);
  if (await access(program).then(() => true, () => false)) return program;
  await check();
  // Without the tools /usr/bin/swiftc opens a window that offers to install them: ask first.
  await run("/usr/bin/xcode-select", ["-p"]).catch(() => {
    throw needsUser("The Xcode Command Line Tools are missing: run `xcode-select --install`, then `bb plugin reload force-click`.");
  });
  const draft = `${program}.new`;
  await writeFile(`${draft}.swift`, source);
  try {
    await run("/usr/bin/swiftc", ["-O", "-o", draft, `${draft}.swift`], { timeout: BUILD_TIMEOUT_MS, signal });
  } catch (error) {
    if (signal.aborted) return null;
    // The next try would fail the same way, and bb would build once a minute for ever.
    const text = String((error as { stderr?: string }).stderr || error);
    throw needsUser(`The helper did not build: ${text.trim().slice(0, 300)}. Check the Xcode tools, then \`bb plugin reload force-click\`.`);
  }
  await rename(draft, program);
  for (const old of await readdir(folder)) if (old.startsWith(PREFIX) && old !== name) await rm(join(folder, old), { force: true });
  return program;
}

/** Runs until the signal aborts. Throws when the helper ends by itself, and bb starts it again. */
export async function listen(program: string, onForce: () => void, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const child = spawn(program, { stdio: ["pipe", "pipe", "ignore"] });
  const stop = () => void child.kill();
  signal.addEventListener("abort", stop, { once: true });
  let denied = false;
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (line === "force") onForce();
    else if (line === "denied") denied = true;
  });
  try {
    const code = await new Promise<number | null>((resolve, reject) => child.once("error", reject).once("close", resolve));
    if (signal.aborted) return;
    if (denied)
      throw needsUser(
        "macOS does not let bb hear the trackpad: switch bb on in System Settings → Privacy & Security → Input Monitoring (not in the list: add it with +), then `bb plugin reload force-click`. macOS gives this permission to bb as a whole: everything bb starts, agents' commands too, could then listen to the keyboard. If that is too much: `bb plugin disable force-click`.",
      );
    throw new Error(`The trackpad helper ended with code ${code}`);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
