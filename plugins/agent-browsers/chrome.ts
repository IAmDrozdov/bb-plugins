// Starts and stops the browsers and says how each one runs.
import { execFile } from "node:child_process";
import { mkdir, readlink, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BROWSERS, firstPreferences, openArguments, profileOf, type Browser, type BrowserId, type Mode } from "./browsers";

export interface Machine {
  platform: NodeJS.Platform;
  dataDir: string;
  /** Runs a program and returns what it printed; rejects when it fails. */
  run: (program: string, args: string[]) => Promise<string>;
  signal: (pid: number, signal: "SIGTERM" | 0) => void;
  /** Does the port answer like Chrome's? */
  answers: (port: number) => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
}

const START_STEPS = 60;
const STEP_MS = 250;

export function createChrome(machine: Machine, keepsWindow: (id: BrowserId) => Promise<boolean> = async () => false) {
  /** One start or stop at a time per browser. */
  const queue = new Map<BrowserId, Promise<unknown>>();
  function inTurn<T>(id: BrowserId, work: () => Promise<T>): Promise<T> {
    const next = (queue.get(id) ?? Promise.resolve()).then(work, work);
    queue.set(id, next.catch(() => undefined));
    return next;
  }

  /** Chrome keeps a link named SingletonLock, `<host>-<pid>`, in the profile it runs on. */
  async function running(browser: Browser): Promise<{ pid: number; mode: Mode } | null> {
    const profile = profileOf(machine.dataDir, browser.id);
    const lock = await readlink(join(profile, "SingletonLock")).catch(() => "");
    const pid = Number(/-(\d+)$/.exec(lock)?.[1] ?? 0);
    if (pid === 0) return null;
    // The pid may belong to something else by now, so its command line has to name this profile.
    const command = await machine.run("/bin/ps", ["-ww", "-o", "args=", "-p", String(pid)]).catch(() => "");
    if (!command.includes(`--user-data-dir=${profile} `)) return null;
    return { pid, mode: command.includes(`--remote-debugging-port=${browser.port}`) ? "agent" : "signin" };
  }

  async function stop(browser: Browser): Promise<void> {
    const now = await running(browser);
    if (now === null) return;
    // A normal quit: Chrome writes the cookies down first.
    machine.signal(now.pid, "SIGTERM");
    for (let step = 0; step < START_STEPS; step++) {
      if ((await running(browser)) === null) return;
      await machine.sleep(STEP_MS);
    }
    throw new Error(`${browser.name} Chrome does not quit`);
  }

  /** Hides the window of a browser that has one, as Cmd+H does. A start and a new tab show it; the page is drawn all the same. */
  async function hide(browser: Browser): Promise<void> {
    const now = await running(browser);
    if (now?.mode !== "agent" || !(await keepsWindow(browser.id))) return;
    const script = `ObjC.import("AppKit"); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${now.pid}).hide`;
    await machine.run("/usr/bin/osascript", ["-l", "JavaScript", "-e", script]).catch(() => undefined);
  }

  async function start(browser: Browser, mode: Mode, urls: readonly string[] = []): Promise<void> {
    if (machine.platform !== "darwin") throw new Error("Agent browsers run on macOS only");
    if (mode === "agent" && (await machine.answers(browser.port))) throw new Error(`Port ${browser.port} is taken by another program`);
    const profile = profileOf(machine.dataDir, browser.id);
    const preferences = join(profile, "Default", "Preferences");
    if ((await stat(preferences).catch(() => null)) === null) {
      await mkdir(join(profile, "Default"), { recursive: true, mode: 0o700 });
      await writeFile(preferences, firstPreferences(browser), { mode: 0o600 });
    }
    await machine.run("/usr/bin/open", openArguments(browser, profile, mode, urls, await keepsWindow(browser.id)));
    for (let step = 0; step < START_STEPS; step++) {
      if (mode === "agent" ? await machine.answers(browser.port) : (await running(browser)) !== null) return await hide(browser);
      await machine.sleep(STEP_MS);
    }
    throw new Error(`${browser.name} Chrome did not start`);
  }

  return {
    running,
    hide,
    /** Starts the browser for agents unless it runs, in either mode. Says whether it had to. */
    ensure: (browser: Browser) =>
      inTurn(browser.id, async () => {
        if ((await running(browser)) !== null) return false;
        await start(browser, "agent");
        return true;
      }),
    /** Restarts the browser in the given mode. */
    restart: (browser: Browser, mode: Mode, urls?: readonly string[]) =>
      inTurn(browser.id, async () => {
        await stop(browser);
        await start(browser, mode, urls);
      }),
    states: async () => await Promise.all(BROWSERS.map(async (browser) => ({ browser, mode: (await running(browser))?.mode ?? null }))),
  };
}
export type Chrome = ReturnType<typeof createChrome>;

export const realMachine = (dataDir: string): Machine => ({
  platform: process.platform,
  dataDir,
  run: (program, args) =>
    new Promise((resolve, reject) => {
      execFile(program, args, { env: { ...process.env, LC_ALL: "C" }, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => (error === null ? resolve(stdout) : reject(error)));
    }),
  signal: (pid, signal) => void process.kill(pid, signal),
  answers: async (port) => {
    try {
      const reply = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1_500) });
      return reply.ok;
    } catch {
      return false;
    }
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});
