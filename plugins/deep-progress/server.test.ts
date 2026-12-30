import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "./server";

const folder = mkdtempSync(join(tmpdir(), "deep-progress-"));
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

test("the estimate runs Claude Code in the language of the setting and without keys that are billed", async () => {
  // Stands in for Claude Code: answers with the language of its prompt and the keys it can see.
  writeFileSync(
    join(folder, "claude"),
    `#!/bin/sh
cat > /dev/null
case "$*" in *"только по-русски"*) said=Russian ;; *"only in English"*) said=English ;; esac
printf '{"structured_output":{"range":null,"confidence":"low","steps":[],"assessment":"%s, %s, %s"}}' "$said" "\${ANTHROPIC_API_KEY:-no key}" "\${ANTHROPIC_AUTH_TOKEN:-no token}"
`,
  );
  chmodSync(join(folder, "claude"), 0o755);
  vi.stubEnv("PATH", folder + delimiter + process.env.PATH);
  vi.stubEnv("ANTHROPIC_API_KEY", "made-up");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "made-up");
  const start = { seq: 2, type: "turn/started", scope: { kind: "turn", turnId: "t" }, data: {}, createdAt: 1000 };
  const activity = { activeBackgroundAgentCount: 0, activeBackgroundCommandCount: 0, activeWorkflowCount: 0 };
  const thread = (id: string) => ({ ...makeThreadResponse({ id, status: "active" }), activity, queuedWork: "none", hasPendingInteraction: false });
  const sdk = {
    threads: {
      get: async ({ threadId }: { threadId: string }) => thread(threadId),
      list: async ({ threadIds, archived }: { threadIds: string[]; archived: boolean }) => (archived ? [] : threadIds.map(thread)),
      experimental_listDescendants: async () => ({ threads: [] }),
      experimental_headState: async () => ({ pendingTodos: null }),
      events: { list: async ({ types }: { types: string[] }) => (types.includes("turn/started") ? [start] : []) },
    },
  };
  const { bb, harness } = createFakePluginHost({ pluginId: "deep-progress", sdk: sdk as never });
  plugin(bb);
  const advise = (threadId: string) => harness.behavior.callRpc("advise", { threadId, start: 1000, working: true });
  expect(await advise("a")).toMatchObject({ advice: { assessment: "English, no key, no token" } });
  await harness.behavior.setSettings({ language: "ru" });
  expect(await advise("b")).toMatchObject({ advice: { assessment: "Russian, no key, no token" } });
  expect(await advise("b")).toEqual({ wait: expect.any(Number) });
  await harness.lifecycle.dispose();
});
