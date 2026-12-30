// Resolves a chat to its worktree and pull requests: the factory task's, else its own folder's.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { indexTasks, prStateSchema, readPrState, readWorktree, type PrState } from "./git.ts";

export const chatGitSchema = z.object({
  /** Null when the chat works in the project's own folder. */
  worktree: z.enum(["clean", "changed", "unpushed"]).nullable(),
  prs: z.array(prStateSchema),
});
export type ChatGit = z.infer<typeof chatGitSchema>;

const EMPTY: ChatGit = { worktree: null, prs: [] };
const FRESH_MS = 8_000;
/** An SDK call is a request of bb to itself, and macOS refuses those over 128 at once: "fetch failed". */
const BB_CALLS = 16;
/** Pull request checks wait for GitHub, so they queue apart from the quick calls. */
const PR_CALLS = 32;
const PR_TIMEOUT_MS = 20_000;

const environmentPrs = z.record(
  z.string(),
  z.object({ outcome: z.string(), pullRequest: z.object({ state: prStateSchema }).optional() }),
);

// Limits work across refreshes, including overlapping sidebar windows.
function limiter(max: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= max) await new Promise<void>((resume) => waiting.push(resume));
    else active++;
    try {
      return await task();
    } finally {
      const resume = waiting.shift();
      if (resume) resume();
      else active--;
    }
  };
}

function oncePerKey<T>(load: (key: string) => Promise<T>) {
  const pending = new Map<string, Promise<T>>();
  return (key: string) => {
    const value = pending.get(key) ?? load(key);
    pending.set(key, value);
    return value;
  };
}

async function worktreeState(check: typeof readWorktree, paths: readonly string[], prs: readonly PrState[]): Promise<ChatGit["worktree"]> {
  const states = (await Promise.all(paths.map(check))).filter((state) => state !== "gone");
  if (states.length === 0) return null;
  // Commits of a merged branch look unpushed once GitHub deletes it.
  const unpushed = states.includes("unpushed") && !prs.includes("merged");
  return states.includes("changed") ? "changed" : unpushed ? "unpushed" : "clean";
}

export function createChatGit(bb: BbPluginApi, runFolders: () => Promise<string[]>) {
  const cache = new Map<string, { at: number; value: Promise<ChatGit> }>();

  const run = limiter(6);
  const ask = limiter(BB_CALLS);
  const askPr = limiter(PR_CALLS);
  const lastPrs = new Map<string, PrState[]>();

  async function sessionsOf(threadId: string): Promise<Set<string>> {
    const events = await ask(() =>
      bb.sdk.threads.events.list({ threadId, types: ["thread/identity"], order: "desc", limit: "20" }));
    const ids = events.map((event) => ("providerThreadId" in event.data ? event.data.providerThreadId : null));
    return new Set(ids.filter((id) => typeof id === "string"));
  }

  async function environmentPr(environmentId: string): Promise<PrState[]> {
    const rows = await askPr(() => bb.sdk.plugins.callRpc({
      pluginId: "bb--github-pr-status",
      method: "pullRequests",
      input: { keys: [environmentId] },
      outputSchema: environmentPrs,
      signal: AbortSignal.timeout(PR_TIMEOUT_MS),
    }));
    const pr = rows[environmentId]?.pullRequest;
    const states = pr === undefined ? [] : [pr.state];
    lastPrs.set(environmentId, states);
    return states;
  }

  return async (threadIds: readonly string[], early = false): Promise<Record<string, ChatGit>> => {
    const worktreeFor = oncePerKey((path) => run(() => readWorktree(path)));
    const prFor = oncePerKey((url) => run(() => readPrState(url)));
    const environmentFor = oncePerKey((environmentId) => ask(() => bb.sdk.environments.get({ environmentId })));
    const prsFor = oncePerKey(environmentPr);
    const build = async () => Promise.all((await runFolders()).map((runs) =>
      indexTasks(runs).catch(() => async () => [])));
    let indexes: ReturnType<typeof build> | undefined;

    async function read(threadId: string): Promise<ChatGit> {
      const [{ environmentId }, sessions] = await Promise.all([ask(() => bb.sdk.threads.get({ threadId })), sessionsOf(threadId)]);
      const factories = sessions.size ? await (indexes ??= build()) : [];
      const tasks = (await Promise.all(factories.map((lookup) => lookup(sessions)))).flat();
      const taskPrs = await Promise.all([...new Set(tasks.flatMap((task) => task.prs))].map(prFor));
      const paths = [...new Set(tasks.flatMap((task) => task.worktrees))];
      const worktree = await worktreeState(worktreeFor, paths, taskPrs);
      if (worktree !== null || taskPrs.length > 0 || environmentId === null) return { worktree, prs: taskPrs };

      const environment = await environmentFor(environmentId);
      if (!environment.isGitRepo || environment.path === null) return EMPTY;
      const prs = await prsFor(environmentId).catch(() => lastPrs.get(environmentId) ?? []);
      return { worktree: environment.isWorktree ? await worktreeState(worktreeFor, [environment.path], prs) : null, prs };
    }

    const now = Date.now();
    for (const [id, entry] of cache) if (now - entry.at > FRESH_MS) cache.delete(id);
    const rows = new Map<string, ChatGit>();
    const all = Promise.all(
      threadIds.map(async (id) => {
        let entry = cache.get(id);
        if (entry === undefined) {
          // Freshness counts from when a read settles, so a slow read is never started twice.
          const fresh = { at: Infinity, value: Promise.resolve(EMPTY) };
          fresh.value = read(id)
            .catch((error: unknown) => {
              bb.log.warn(`git facts for ${id}: ${error instanceof Error ? error.message : String(error)}`);
              return EMPTY;
            })
            .finally(() => {
              fresh.at = Date.now();
            });
          entry = fresh;
          cache.set(id, entry);
        }
        rows.set(id, await entry.value);
      }),
    );
    // Give the sidebar ready rows without waiting for the slowest GitHub check.
    // The follow-up for missing ids reuses the same in-flight promises.
    if (early) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([all, new Promise<void>((done) => { timer = setTimeout(done, 150); })]);
      } finally {
        clearTimeout(timer);
      }
    } else await all;
    return Object.fromEntries(rows);
  };
}
