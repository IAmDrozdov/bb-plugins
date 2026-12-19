import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findTasks, indexTasks, readWorktree } from "../git.ts";

test("tells a clean worktree from one with local changes or unpushed commits", async () => {
  const dir = await mkdtemp(join(tmpdir(), "repo-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args]);
  git("init", "-q", "-b", "main");
  await writeFile(join(dir, "a.txt"), "1");
  assert.equal(await readWorktree(dir), "changed");
  git("add", ".");
  git("commit", "-qm", "one");
  assert.equal(await readWorktree(dir), "unpushed");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  assert.equal(await readWorktree(dir), "clean");
  assert.equal(await readWorktree(join(dir, "missing")), "gone");
});

test("links a session to its factory tasks", async () => {
  const root = await mkdtemp(join(tmpdir(), "factory-"));
  const runs = join(root, "agent_runs", "runs");
  const add = async (id: string, record: object) => {
    const run = join(runs, id);
    await mkdir(join(run, "worktrees", "api"), { recursive: true });
    await writeFile(join(run, "record.json"), JSON.stringify(record));
  };
  await add("TASK-1", { sessions: [{ id: "s1" }], prs: { api: "https://github.com/o/api/pull/7" } });
  await add("TASK-2", { sessions: [{ id: "s2" }, { id: "s3" }] });
  const lookup = await indexTasks(runs);
  assert.equal((await lookup(new Set(["s2", "s3"]))).length, 1);
  assert.equal((await lookup(new Set(["s3", "s1"])))[0]?.prs[0], "https://github.com/o/api/pull/7");
  assert.deepEqual(await lookup(new Set(["missing"])), []);
  assert.deepEqual(await findTasks(runs, new Set(["s1"])), [
    { prs: ["https://github.com/o/api/pull/7"], worktrees: [join(runs, "TASK-1", "worktrees", "api")] },
  ]);
});
