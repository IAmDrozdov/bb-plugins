import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, expect, test } from "vitest";
import { parseReviewers } from "../reviewers";
import { reviewPrompt } from "../reviews";
import plugin from "../server";
import { stringsFor } from "../strings";

const en = stringsFor("en");

const LIST = [
  { provider: "codex", model: "gpt-9", level: "xhigh", name: "GPT-9" },
  { provider: "acp-demo", model: "demo-1", level: "high" },
];
const [GPT, DEMO] = ["codex/gpt-9/xhigh", "acp-demo/demo-1/high"] as const;

let dispose: () => Promise<unknown> = async () => {};
afterEach(() => dispose());

function setup({ list = LIST as object[], environmentId = "env1" as string | null, refuse = "" } = {}) {
  const threads: { id: string; status: string; createdAt: number; metadata: object; args: Record<string, unknown> }[] = [];
  const sdk = {
    providers: {
      list: async () => [
        { id: "codex", capabilities: { permissionModes: ["accept-edits", "auto", "full"] } },
        { id: "acp-demo", capabilities: { permissionModes: ["accept-edits", "full"] } },
      ],
    },
    threads: {
      get: async ({ threadId }: { threadId: string }) => makeThreadResponse({ id: threadId, projectId: "proj_1", environmentId }),
      list: async ({ parentThreadId }: { parentThreadId: string }) => threads.filter(({ args }) => args.parentThreadId === parentThreadId),
      experimental_listPluginMetadata: async ({ threadIds }: { threadIds: string[] }) => ({
        threads: threads.filter(({ id }) => threadIds.includes(id)).map(({ id, metadata }) => ({ threadId: id, metadata })),
      }),
      spawn: async (args: Record<string, unknown>) => {
        if (args.providerId === refuse) throw new Error("signed out");
        const id = `thr_r${threads.length + 1}`;
        threads.push({ id, status: "starting", createdAt: threads.length, metadata: args.pluginMetadata as object, args });
        return makeThreadResponse({ id });
      },
    },
  };
  const { bb, harness } = createFakePluginHost({ pluginId: "small-input", sdk: sdk as never, settings: { reviewers: JSON.stringify(list) } });
  plugin(bb);
  dispose = () => harness.lifecycle.dispose();
  return {
    threads,
    start: (...reviewers: string[]) => harness.behavior.callRpc("start", { threadId: "thr_1", reviewers }),
    running: () => harness.behavior.callRpc("running", { threadId: "thr_1" }),
  };
}

test("each chosen model gets a child thread in the chat's folder, in the careful mode of its provider", async () => {
  const { threads, start, running } = setup();
  const result = { running: [{ id: GPT, threadId: "thr_r1" }, { id: DEMO, threadId: "thr_r2" }] };
  expect(await start(GPT, DEMO)).toEqual({ ...result, failed: [] });
  expect(await running()).toEqual({ running: [...result.running].reverse() });
  expect(threads.map(({ args }) => args)).toMatchObject([
    { parentThreadId: "thr_1", projectId: "proj_1", environment: { type: "reuse", environmentId: "env1" }, providerId: "codex", model: "gpt-9", reasoningLevel: "xhigh", permissionMode: "auto", title: "Review: GPT-9" },
    { providerId: "acp-demo", model: "demo-1", reasoningLevel: "high", permissionMode: "accept-edits", title: "Review: demo-1" },
  ]);
});

test("the mode of the setting counts, and a chat without a folder has the project's", async () => {
  const { threads, start } = setup({ list: [{ ...LIST[1], permissionMode: "full" }], environmentId: null });
  await start(DEMO);
  expect(threads[0]!.args).toMatchObject({ permissionMode: "full", environment: { type: "project-default" } });
  expect(threads[0]!.args.prompt).toContain("no folder of its own");
});

test("a double click starts one review; after its end the model can be asked again", async () => {
  const { threads, start, running } = setup();
  const [first, second] = await Promise.all([start(GPT), start(GPT)]);
  expect(second).toEqual(first);
  expect(threads).toHaveLength(1);
  threads[0]!.status = "idle";
  expect(await running()).toEqual({ running: [] });
  await start(GPT);
  expect(threads).toHaveLength(2);
  // An answer to the old review wakes it: the panel still means the new one.
  threads[0]!.status = "active";
  expect(await running()).toEqual({ running: [{ id: GPT, threadId: "thr_r2" }] });
});

test("a model that cannot start does not stop the other", async () => {
  const { start } = setup({ refuse: "codex" });
  expect(await start(GPT, DEMO)).toEqual({ running: [{ id: DEMO, threadId: "thr_r1" }], failed: [{ id: GPT, message: "signed out" }] });
});

test("only the models of the setting can be started", async () => {
  const { threads, start } = setup();
  await expect(start("codex/other/high")).rejects.toThrow("reviewers");
  expect(threads).toEqual([]);
});

test("the prompt names the chat, the reviewer and the others of the round", () => {
  const [gpt, demo] = parseReviewers(JSON.stringify(LIST), en);
  const alone = reviewPrompt("thr_1", gpt!, [gpt!]);
  expect(alone).toContain("bb thread log thr_1");
  expect(alone).toContain("the agent's own folder");
  expect(alone).toContain("Review by GPT-9 (Extra High)");
  expect(alone).not.toContain("Started together");
  expect(reviewPrompt("thr_1", gpt!, [gpt!, demo!])).toContain("Started together with it: demo-1.");
});

test("the setting: empty is no reviewer, a mistake is said, a double counts once", () => {
  expect(parseReviewers(undefined, en)).toEqual([]);
  expect(parseReviewers(" ", en)).toEqual([]);
  expect(parseReviewers(JSON.stringify([LIST[0], LIST[0]]), en)).toEqual([{ id: GPT, provider: "codex", model: "gpt-9", level: "xhigh", name: "GPT-9" }]);
  expect(() => parseReviewers("[", en)).toThrow();
  expect(() => parseReviewers("{}", en)).toThrow("must be a JSON list");
  expect(() => parseReviewers('[{"provider":"codex","model":"gpt-9"}]', en)).toThrow("entry 1: the field “level” is missing");
  expect(() => parseReviewers("[null]", en)).toThrow("the field “provider” is missing");
  expect(() => parseReviewers(JSON.stringify([{ ...LIST[0], permissionMode: "root" }]), en)).toThrow("permissionMode");
});
