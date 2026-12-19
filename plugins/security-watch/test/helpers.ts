import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { ENGINE_SCRIPT, writeEngine, writeFixtures, type Scenario } from "../scripts/fixtures";
import { createPlugin } from "../server";
import type { Exec } from "../engine";

/** A temporary folder with a scenario's records, or with an engine that has not run yet. */
export function folders(scenario: Scenario | null, count = 12) {
  const root = mkdtempSync(join(tmpdir(), "security-watch-"));
  if (scenario === null) return { root, state: join(root, "state"), repo: writeEngine(join(root, "shop")) };
  const { state, repo } = writeFixtures(root, scenario, count);
  return { root, state, repo };
}

export interface Call {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
}

/** The plugin on a fake bb with a real folder of records; the engine answers from `replies`. */
export async function start(state: string, repo: string, replies: Record<string, unknown> = {}, settings: Record<string, string> = {}) {
  const calls: Call[] = [];
  const exec: Exec = async (command, args, { env, cwd }) => {
    calls.push({ command, args, env, cwd });
    const reply = replies[args[1]!] ?? { ok: true };
    if (reply instanceof Error) throw reply;
    return { stdout: typeof reply === "string" ? reply : JSON.stringify(reply), stderr: "" };
  };
  const host = createFakePluginHost({
    pluginId: "security-watch",
    settings: { stateFolder: state, repoPath: repo, engineScript: ENGINE_SCRIPT, ...settings },
    sdk: {
      system: { config: async () => ({ primaryHostId: "host_1" }) as never },
      projects: { list: async () => [{ name: "Shop", sources: [{ hostId: "host_1", path: repo }, { hostId: "host_2", path: "/" }] }, { name: "Gone", sources: [{ hostId: "host_1", path: join(repo, "gone") }] }] as never },
    },
  });
  await createPlugin(exec)(host.bb);
  const call = <T = any>(method: string, input: unknown = null) => host.harness.behavior.callRpc(method, input) as Promise<T>;
  return { ...host, calls, call };
}

export const put = (folder: string, kind: string, id: string, content: unknown) =>
  writeFileSync(join(folder, kind, `${id}.json`), typeof content === "string" ? content : JSON.stringify(content));
