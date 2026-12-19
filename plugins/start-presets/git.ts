// Reads worktrees, pull requests and the factories' task records.
import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

const run = promisify(execFile);
// The server started from Finder has no Homebrew in PATH, and `gh` lives there.
const env = {
  ...process.env,
  PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin`,
  // A repository's own config may name a command as its file monitor, and `git status` would run it.
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "core.fsmonitor",
  GIT_CONFIG_VALUE_0: "false",
};

/** "gone" when the folder is missing or is not a git repository. */
export async function readWorktree(path: string): Promise<"clean" | "changed" | "unpushed" | "gone"> {
  // --no-optional-locks: the agent may be running git in the same folder.
  const git = (...args: string[]) =>
    run("git", ["--no-optional-locks", "-C", path, ...args], { env, timeout: 10_000, maxBuffer: 16 * 1024 * 1024 });
  try {
    if ((await git("status", "--porcelain")).stdout !== "") return "changed";
    const local = await git("rev-list", "--max-count=1", "HEAD", "--not", "--remotes");
    return local.stdout === "" ? "clean" : "unpushed";
  } catch {
    return "gone";
  }
}

export const prStateSchema = z.enum(["open", "draft", "merged", "closed", "unknown"]);
export type PrState = z.infer<typeof prStateSchema>;

const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;
const FRESH_MS = 60_000;
const prs = new Map<string, { at: number; state: PrState }>();
const ghSchema = z.object({ state: z.enum(["OPEN", "MERGED", "CLOSED"]), isDraft: z.boolean() });

async function fetchPrState(url: string): Promise<PrState> {
  try {
    const { stdout } = await run("gh", ["pr", "view", url, "--json", "state,isDraft"], { env, timeout: 15_000 });
    const { state, isDraft } = ghSchema.parse(JSON.parse(stdout));
    return state === "OPEN" ? (isDraft ? "draft" : "open") : state === "MERGED" ? "merged" : "closed";
  } catch {
    return prs.get(url)?.state ?? "unknown";
  }
}

export async function readPrState(url: string): Promise<PrState> {
  if (!PR_URL.test(url)) return "unknown";
  const cached = prs.get(url);
  if (cached === undefined || (cached.state !== "merged" && Date.now() - cached.at > FRESH_MS))
    prs.set(url, { at: Date.now(), state: await fetchPrState(url) });
  return prs.get(url)?.state ?? "unknown";
}

export interface TaskLink {
  prs: string[];
  worktrees: string[];
}

const recordSchema = z.object({
  sessions: z.array(z.object({ id: z.string() })).nullish(),
  prs: z.record(z.string(), z.string()).nullish(),
});
type TaskRecord = z.infer<typeof recordSchema>;
const records = new Map<string, { mtimeMs: number; record: TaskRecord | null }>();

async function readRecord(file: string): Promise<TaskRecord | null> {
  const { mtimeMs } = await stat(file);
  const cached = records.get(file);
  if (cached?.mtimeMs === mtimeMs) return cached.record;
  const parsed = recordSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
  const record = parsed.success ? parsed.data : null;
  records.set(file, { mtimeMs, record });
  return record;
}

/** One index per refresh, shared by every row. `runs` is the folder with one folder per run, each with record.json and worktrees/<repo>. */
export async function indexTasks(runs: string) {
  type Task = { order: number; read: () => Promise<TaskLink> };
  const index = new Map<string, Task[]>();
  const ids = await readdir(runs);
  for (let start = 0; start < ids.length; start += 32) {
    await Promise.all(ids.slice(start, start + 32).map(async (id, offset) => {
      const record = await readRecord(join(runs, id, "record.json")).catch(() => null);
      if (!record?.sessions?.length) return;
      const dir = join(runs, id, "worktrees");
      let result: Promise<TaskLink> | undefined;
      const task: Task = {
        order: start + offset,
        read: () => result ??= readdir(dir).catch((): string[] => []).then((repos) => ({
          prs: Object.values(record.prs ?? {}),
          worktrees: repos.filter((name) => !name.startsWith(".")).map((name) => join(dir, name)),
        })),
      };
      for (const { id } of record.sessions) {
        const list = index.get(id) ?? [];
        list.push(task);
        index.set(id, list);
      }
    }));
  }
  return (sessions: ReadonlySet<string>) => {
    const matches = new Set<Task>();
    for (const id of sessions) for (const task of index.get(id) ?? []) matches.add(task);
    return Promise.all([...matches].sort((a, b) => a.order - b.order).map((task) => task.read()));
  };
}

export async function findTasks(runs: string, sessionIds: ReadonlySet<string>): Promise<TaskLink[]> {
  return (await indexTasks(runs))(sessionIds);
}
