// Host entry: reads Claude Code and Codex session logs on this machine (only counters and titles leave it),
// runs the «Диск» scan, cleanup and transcript archive (disk-host.ts) and samples processes (system-host.ts).
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { execFile } from "node:child_process";
import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { cpus, homedir, totalmem } from "node:os";
import { join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { createDiskHost } from "./disk-host";
import { createSystemHost } from "./system-host";
import { hostContract, type LogFile } from "./host-contract";
import { addUsage, emptyHour, parseLines, relevantLines, SECOND, type Carry, type HourUsage, type LimitReading, type Provider } from "./usage-parse";

const UUID = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const SESSION_FILE = new RegExp(`^(${UUID})\\.jsonl$`, "i");
const SESSION_DIR = new RegExp(`^${UUID}$`, "i");
const ROLLOUT = new RegExp(`(?:^|/)rollout-[^/]*-(${UUID})\\.jsonl$`, "i");
const CHUNK = 8 * 1024 * 1024;

const claudeProjects = () => resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
const codexHome = () => resolve(process.env.CODEX_HOME || join(homedir(), ".codex"));
const AGENT_FILE = /(?:^|\/)agent-[\w-]+\.jsonl$/;

const realOf = (path: string) => realpath(path).catch(() => path);

/** The second account's log folder; null when it is the first account's, by a link too: its logs would count twice. */
async function secondProjects(dir: string | null): Promise<string | null> {
  if (dir === null) return null;
  const projects = resolve(dir.startsWith("~/") ? join(homedir(), dir.slice(2)) : dir, "projects");
  return (await realOf(projects)) === (await realOf(claudeProjects())) ? null : projects;
}

async function entries(dir: string) {
  return readdir(dir, { withFileTypes: true }).catch(() => []);
}

async function listFiles(since: number, second: { dir: string; since: number } | null): Promise<LogFile[]> {
  const found: LogFile[] = [];
  const add = async (path: string, provider: Provider, sessionId: string, from = since) => {
    const info = await stat(path).catch(() => null);
    if (info?.isFile() && info.mtimeMs >= from)
      found.push({ path, provider, sessionId: sessionId.toLowerCase(), size: info.size, mtimeMs: info.mtimeMs });
  };

  const claude = async (projects: string, provider: Provider, from: number) => {
    for (const project of await entries(projects)) {
      if (!project.isDirectory()) continue;
      const folder = join(projects, project.name);
      for (const entry of await entries(folder)) {
        const main = entry.isFile() ? SESSION_FILE.exec(entry.name) : null;
        if (main?.[1]) await add(join(folder, entry.name), provider, main[1], from);
        else if (entry.isDirectory() && SESSION_DIR.test(entry.name)) {
          // Subagents, workflow agents under `workflows/<id>/` included, count toward the session.
          const agents = join(folder, entry.name, "subagents");
          for (const relative of await readdir(agents, { recursive: true }).catch(() => [] as string[]))
            if (AGENT_FILE.test(relative)) await add(join(agents, relative), provider, entry.name, from);
        }
      }
    }
  };
  await claude(claudeProjects(), "claude-code", since);
  const extra = await secondProjects(second?.dir ?? null);
  if (extra !== null && second !== null) await claude(extra, SECOND, second.since);

  const codex = codexHome();
  const sessions = join(codex, "sessions");
  const nested = await readdir(sessions, { recursive: true }).catch(() => [] as string[]);
  for (const relative of nested) {
    const match = ROLLOUT.exec(relative);
    if (match?.[1]) await add(join(sessions, relative), "codex", match[1]);
  }
  for (const entry of await entries(join(codex, "archived_sessions"))) {
    const match = entry.isFile() ? ROLLOUT.exec(entry.name) : null;
    if (match?.[1]) await add(join(codex, "archived_sessions", entry.name), "codex", match[1]);
  }
  return found;
}

/** Only log files under the log folders are readable through this entry, symlinks resolved. */
async function allowed(path: string, second: string | null): Promise<boolean> {
  if (resolve(path) !== path || !path.endsWith(".jsonl")) return false;
  const real = await realpath(path);
  const roots = [claudeProjects(), await secondProjects(second), join(codexHome(), "sessions"), join(codexHome(), "archived_sessions")];
  for (const root of roots) {
    const base = root === null ? null : await realpath(root).catch(() => null);
    if (base !== null && real.startsWith(base + sep)) return true;
  }
  return false;
}

async function readFrom(
  file: { path: string; provider: Provider; sessionId: string; offset: number; carry: string },
  second: string | null,
  signal: AbortSignal,
) {
  if (!(await allowed(file.path, second))) throw new Error(`Not a session log: ${file.path}`);
  const info = await stat(file.path);
  let offset = file.offset;
  let carry: Carry;
  try {
    carry = JSON.parse(file.carry) as Carry;
  } catch {
    carry = {};
  }
  const reset = info.size < offset;
  if (reset) {
    offset = 0;
    carry = {};
  }
  const hours = new Map<number, HourUsage>();
  let aiTitle: string | null = null;
  let customTitle: string | null = null;
  let limit: LimitReading | null = null;
  const handle = await open(file.path, "r");
  try {
    let position = offset;
    let pending = Buffer.alloc(0);
    // Stop at the size seen now: a file still being written is read further next time.
    while (position < info.size) {
      signal.throwIfAborted();
      const length = Math.min(CHUNK, info.size - position);
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      if (bytesRead === 0) break;
      position += bytesRead;
      const data = pending.length ? Buffer.concat([pending, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead);
      const { lines, consumed } = relevantLines(data);
      pending = Buffer.from(data.subarray(consumed));
      const chunk = parseLines(lines, file.provider, file.sessionId, carry);
      carry = chunk.carry;
      aiTitle = chunk.aiTitle ?? aiTitle;
      customTitle = chunk.customTitle ?? customTitle;
      limit = chunk.limit ?? limit;
      for (const bucket of chunk.hours) {
        const sum = hours.get(bucket.hour) ?? emptyHour(bucket.hour);
        addUsage(sum, bucket);
        hours.set(bucket.hour, sum);
      }
    }
    return {
      path: file.path,
      reset,
      offset: position - pending.length,
      size: info.size,
      mtimeMs: info.mtimeMs,
      carry: JSON.stringify(carry),
      hours: [...hours.values()],
      limit,
      aiTitle,
      customTitle,
    };
  } finally {
    await handle.close();
  }
}

async function claudeDesktopSessions() {
  const root = join(homedir(), "Library", "Application Support", "Claude", "claude-code-sessions");
  const files = await readdir(root, { recursive: true }).catch(() => [] as string[]);
  const found: { sessionId: string; appSessionId: string; title: string }[] = [];
  for (const relative of files) {
    if (!/(?:^|\/)local_[\w-]+\.json$/.test(relative)) continue;
    try {
      const row = JSON.parse(await readFile(join(root, relative), "utf8")) as Record<string, unknown>;
      const cli = row.cliSessionId, app = row.sessionId, title = row.title;
      if (typeof cli !== "string" || !SESSION_DIR.test(cli)) continue;
      if (typeof app !== "string" || !/^local_[A-Za-z0-9-]{1,64}$/.test(app)) continue;
      found.push({ sessionId: cli.toLowerCase(), appSessionId: app, title: typeof title === "string" ? title : "" });
    } catch {
      // A file being rewritten by the app; the next refresh reads it.
    }
  }
  return found;
}

async function codexNames() {
  const home = codexHome();
  const databases = (await entries(home))
    .map((entry) => /^state_(\d+)\.sqlite$/.exec(entry.name))
    .filter((match): match is RegExpExecArray => match !== null)
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  const newest = databases[0];
  if (newest === undefined) return [];
  try {
    const { stdout } = await promisify(execFile)(
      "sqlite3",
      ["-readonly", "-json", join(home, newest[0]), "SELECT id, name FROM threads WHERE name IS NOT NULL AND name != ''"],
      { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 },
    );
    const rows = stdout.trim() ? (JSON.parse(stdout) as { id: unknown; name: unknown }[]) : [];
    return rows
      .filter((row): row is { id: string; name: string } => typeof row.id === "string" && typeof row.name === "string")
      .map((row) => ({ sessionId: row.id.toLowerCase(), title: row.name }));
  } catch {
    return [];
  }
}

/** Tools live in Homebrew and user folders that a daemon's PATH may not have. */
const TOOL_PATH = [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin"), join(homedir(), ".cargo", "bin"), "/usr/bin", "/bin", "/usr/sbin"]
  .filter(Boolean)
  .join(":");
// A repository's own config may name a command as its file monitor, and `git status` would run it.
const NO_FSMONITOR = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "false" };
type Run = Parameters<typeof createDiskHost>[0]["run"];
const run: Run = (argv, options) =>
  new Promise((done) => {
    const [bin, ...args] = argv;
    execFile(
      bin as string,
      args,
      { cwd: options?.cwd, timeout: options?.timeoutMs ?? 60_000, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, PATH: TOOL_PATH, GIT_TERMINAL_PROMPT: "0", ...NO_FSMONITOR, UV_LOCK_TIMEOUT: "30" } },
      (error, stdout, stderr) => {
        // Killed by the timeout or cut at maxBuffer: the output is partial, which callers must not trust.
        const cut = error !== null && (error.killed || error.signal != null || error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER");
        const code = error === null ? 0 : cut ? -1 : typeof error.code === "number" ? error.code : 1;
        done({ code, stdout: String(stdout), stderr: String(stderr || (error && code !== 0 ? error.message : "")) });
      },
    );
  });
const disk = createDiskHost({
  home: homedir(),
  caseInsensitive: process.platform === "darwin" || process.platform === "win32",
  sealed: [process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME].filter((path): path is string => typeof path === "string" && path.startsWith("/")).map((path) => resolve(path)),
  now: () => Date.now(),
  run,
});
const system = createSystemHost({
  platform: process.platform,
  run,
  cpus,
  totalmem,
  readFile: (path) => readFile(path, "utf8"),
  now: () => Date.now(),
});

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    usage_files: async ({ since, second }) => ({ files: await listFiles(since, second) }),
    usage_read: async ({ files, second }, { signal }) => {
      const read = [];
      const failed = [];
      for (const file of files) {
        try {
          read.push(await readFrom(file, second, signal));
        } catch (error) {
          signal.throwIfAborted();
          // A log deleted since it was listed, or unreadable: the rest of the batch still counts.
          failed.push({ path: file.path, error: error instanceof Error ? error.message : String(error) });
        }
      }
      return { files: read, failed };
    },
    usage_names: async () => {
      const [claude, codex] = await Promise.all([claudeDesktopSessions(), codexNames()]);
      return { claude, codex };
    },
    disk_scan: (input) => disk.scan(input),
    disk_clean: async ({ items, ...input }) => ({ results: await disk.clean(items, input) }),
    disk_archive: (input) => disk.archive(input),
    system_sample: (input) => system.sample(input),
  },
});
