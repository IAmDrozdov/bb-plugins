import assert from "node:assert/strict";
import { test } from "node:test";
import { createChatGit } from "../chat-git.ts";

type Bb = Parameters<typeof createChatGit>[0];

test("asks bb about many chats a few at a time and answers for each", async () => {
  let active = 0;
  let most = 0;
  const failures: string[] = [];
  const answer = async <T>(value: T): Promise<T> => {
    most = Math.max(most, ++active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active--;
    return value;
  };
  const bb = {
    log: { warn: (text: string) => failures.push(text) },
    sdk: {
      threads: {
        get: ({ threadId }: { threadId: string }) => answer({ environmentId: `env-${threadId}` }),
        events: { list: () => answer([]) },
      },
      environments: { get: () => answer({ isGitRepo: true, isWorktree: false, path: "/Users/me/acme" }) },
      plugins: {
        callRpc: ({ input }: { input: { keys: string[] } }) =>
          answer({ [input.keys[0]!]: { outcome: "found", pullRequest: { state: "open" } } }),
      },
    },
  } as unknown as Bb;
  const chatGit = createChatGit(bb, async () => []);
  const ids = Array.from({ length: 200 }, (_, index) => `t${index}`);
  // Two windows ask at once.
  const [facts] = await Promise.all([chatGit(ids), chatGit(ids.map((id) => `${id}b`))]);
  assert.deepEqual(failures, []);
  assert.equal(Object.keys(facts).length, 200);
  assert.deepEqual(facts.t7, { worktree: null, prs: ["open"] });
  assert.ok(most <= 48, `${most} calls at once`);
});
