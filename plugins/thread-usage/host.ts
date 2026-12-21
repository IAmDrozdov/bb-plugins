import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { hostContract } from "./host-contract";
import { parseSession } from "./sessions";
import { readJournal } from "./agent-journal";
import { cachedSession } from "./session-cache";

async function locate(provider: string, id: string, since: number) {
  if (provider === "claude-code") {
    const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
    const dirs = await readdir(projects, { withFileTypes: true });
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      const file = join(projects, dir.name, id + ".jsonl");
      if (
        await lstat(file).then(
          (s) => s.isFile(),
          () => false,
        )
      )
        return file;
    }
  } else {
    // Rollouts are partitioned by local creation date. UUIDv7 embeds that time.
    const stamp = id[14] === "7" ? parseInt(id.slice(0, 13).replace("-", ""), 16) : since;
    const root = process.env.CODEX_HOME || join(homedir(), ".codex");
    const dirs = [0, -1, 1].map((offset) =>
      join(root, "sessions", ...new Date(stamp + offset * 86400000).toISOString().slice(0, 10).split("-")),
    );
    for (const dir of [...dirs, join(root, "archived_sessions")]) {
      const files = await readdir(dir, { withFileTypes: true }).catch(() => []);
      const match = files.find(
        (f) => f.isFile() && f.name.startsWith("rollout-") && f.name.endsWith(id + ".jsonl"),
      );
      if (match) return join(dir, match.name);
    }
  }
}

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    async workflowAgent(query, { signal }) {
      const file = await locate("claude-code", query.id, 0);
      return file ? readJournal(file, query, signal) : {};
    },
    async session({ provider, id, since, completed }, { signal }) {
      const file = await locate(provider, id, since);
      if (!file) return { calls: [], partial: false };
      async function read(path: string) {
        const stream = createReadStream(path, { signal });
        try {
          return await parseSession(
            createInterface({ input: stream, crlfDelay: Infinity }),
            provider,
            id,
            since,
          );
        } finally {
          stream.destroy();
        }
      }
      const parse = (path: string) => completed
        ? cachedSession(path, provider, id, since, () => read(path), signal)
        : read(path);
      const main = await parse(file);
      // Subagent calls belong to this response only, never to the cached parent.
      const result = { ...main, calls: [...main.calls] };
      if (provider === "claude-code") {
        const folder = join(file.slice(0, -6), "subagents");
        const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
        let n = 0;
        for (const entry of entries) {
          if (!entry.isFile() || !/^agent-[\w-]+\.jsonl$/.test(entry.name)) continue;
          try {
            const child = await parse(join(folder, entry.name));
            const agent = "Agent " + ++n;
            for (const c of child.calls) result.calls.push({ ...c, agent });
            result.partial ||= child.partial;
          } catch {
            signal.throwIfAborted();
            result.partial = true;
          }
        }
      }
      return result;
    },
  },
});
