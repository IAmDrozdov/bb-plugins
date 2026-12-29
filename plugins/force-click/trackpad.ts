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

/** Null when the signal stopped it: bb waits only seconds for a plugin to end, a build can take longer. */
export async function buildHelper(folder: string, signal: AbortSignal, source = HELPER_SOURCE): Promise<string | null> {
  const name = PREFIX + createHash("sha256").update(source).digest("hex").slice(0, 12);
  const program = join(folder, name);
  if (await access(program).then(() => true, () => false)) return program;
  // Without the tools /usr/bin/swiftc opens a window that offers to install them: ask first.
  await run("/usr/bin/xcode-select", ["-p"]).catch(() => {
    throw needsUser("Нужны инструменты командной строки Xcode: выполни `xcode-select --install`, затем `bb plugin reload force-click`.");
  });
  const draft = `${program}.new`;
  await writeFile(`${draft}.swift`, source);
  try {
    await run("/usr/bin/swiftc", ["-O", "-o", draft, `${draft}.swift`], { timeout: BUILD_TIMEOUT_MS, signal });
  } catch (error) {
    if (signal.aborted) return null;
    // The next try would fail the same way, and bb would build once a minute for ever.
    const text = String((error as { stderr?: string }).stderr || error);
    throw needsUser(`Не собрался помощник: ${text.trim().slice(0, 300)}. Проверь инструменты Xcode, затем \`bb plugin reload force-click\`.`);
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
        "macOS не даёт слышать трекпад: включи bb в «Системные настройки → Конфиденциальность и безопасность → Мониторинг ввода» (нет в списке: добавь через «+»), затем `bb plugin reload force-click`.",
      );
    throw new Error(`The trackpad helper ended with code ${code}`);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
