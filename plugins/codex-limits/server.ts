// Tells bb's Provider retry when a stopped Codex account opens again, and the page what to write. See README.md.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { blockOf, blockOfUsage, type Block, type Next } from "./limits";
import { LANGUAGES } from "./text";

const CODEX = "codex";
const CODEX_PLUGIN = "provider-codex";
const RETRY_METHOD = "provider-retry.v1.availability";
/** Provider retry waits five seconds for an answer, and a late one stops its own plans too. */
const ANSWER_MS = 4_000;
const USAGE_MS = 3_000;
/** Threads that stop together share one look at the usage. */
const SHARED_MS = 60_000;
/** The usage of now says nothing about an error older than this. */
const FRESH_MS = 10 * 60_000;
/** A usage that could not be read is asked for again after this. */
const AGAIN_MS = 20_000;
/** Within this time Provider retry has queued a retry or decided not to. */
const DECIDED_MS = 6_000;
const KEPT = 500;

const blockSchema = z.object({ window: z.enum(["five-hour", "weekly", "other"]), resetsAt: z.number() });
const storedSchema = z.record(z.string(), blockSchema);

const resourcesSchema = z.object({
  resources: z.array(
    z.object({
      id: z.string(),
      providerId: z.string(),
      scope: z.object({ kind: z.string(), hostId: z.string().optional() }),
    }),
  ),
});
const usageSchema = z.object({
  usage: z.object({
    status: z.string(),
    windows: z
      .array(
        z.object({
          kind: z.string(),
          usedPercent: z.number(),
          resetsAt: z.string().nullable(),
          model: z.string().nullable(),
        }),
      )
      .default([]),
  }),
});

export const rpcContract = defineRpcContract({
  limits: {
    input: z.object({ threadId: z.string().min(1), seqs: z.array(z.number().int().nonnegative()).max(100) }).strict(),
    output: z.object({
      limits: z.array(blockSchema.extend({ seq: z.number(), next: z.enum(["waiting", "manual", "none"]), said: z.string() })),
    }),
  },
});

export const retryContract = defineRpcContract({
  [RETRY_METHOD]: {
    input: z.object({ threadId: z.string().min(1), requestId: z.string().min(1) }),
    output: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("not-routed") }),
      z.object({ kind: z.literal("blocked"), retryAt: z.number().int().nonnegative() }),
    ]),
    experimental_description: "When the plan window that stopped a Codex turn opens again.",
  },
});

type Reason = Block & { said: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export default function plugin(bb: BbPluginApi) {
  bb.settings.define({
    language: { type: "select", label: "Language", options: [...LANGUAGES], experimental_optionLabels: { en: "English", ru: "Русский" }, default: "en" },
  });
  /** Settled answers by thread and event: an event never changes. */
  const known = new Map<string, Reason | null>();
  const running = new Map<string, Promise<Reason | null>>();
  /** The last block seen on each machine's account. */
  const machines = new Map<string, { block: Block; at: number }>();
  /** The look at the usage that runs now, by machine: threads that fail together wait for the same one. */
  const looking = new Map<string, Promise<Block | null>>();
  let writes: Promise<unknown> = Promise.resolve();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const storeKey = (threadId: string) => `blocks:${threadId}`;
  const changed = (threadId: string) => bb.realtime.publish("changed", { threadId });
  /** The pages ask again after this time. One wait per thread and reason. */
  function changedIn(ms: number, threadId: string, reason: string) {
    const key = `${reason}:${threadId}`;
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      changed(threadId);
    }, ms));
  }

  async function stored(threadId: string) {
    const parsed = storedSchema.safeParse(await bb.storage.kv.get(storeKey(threadId)));
    return parsed.success ? parsed.data : {};
  }
  /** One write at a time: two errors of a thread are often read together. */
  function store(threadId: string, seq: number, block: Block) {
    const write = writes.then(async () => bb.storage.kv.set(storeKey(threadId), { ...(await stored(threadId)), [seq]: block }));
    writes = write.catch(() => {});
    return write;
  }

  async function blockOfAccount(threadId: string): Promise<Block | null> {
    const { environmentId } = await bb.sdk.threads.get({ threadId });
    if (environmentId === null) return null;
    const { hostId } = await bb.sdk.environments.get({ environmentId });
    const last = machines.get(hostId);
    if (last !== undefined && Date.now() - last.at < SHARED_MS && last.block.resetsAt > Date.now()) return last.block;
    let look = looking.get(hostId);
    if (look === undefined) {
      look = lookAt(hostId).finally(() => looking.delete(hostId));
      looking.set(hostId, look);
    }
    return look;
  }

  async function lookAt(hostId: string): Promise<Block | null> {
    const signal = AbortSignal.timeout(USAGE_MS);
    const call = <T>(method: string, input: Record<string, string | boolean>, outputSchema: z.ZodType<T>) =>
      bb.sdk.plugins.callRpc({ pluginId: CODEX_PLUGIN, method, input, outputSchema, signal });
    const { resources } = await call("provider-usage.v1.listResources", {}, resourcesSchema);
    const own = resources.find(({ providerId, scope }) => providerId === CODEX && scope.hostId === hostId);
    if (own === undefined) return null;
    const { usage } = await call("provider-usage.v1.getResource", { resourceId: own.id, refresh: true }, usageSchema);
    if (usage.status !== "ok") throw new Error(`Codex usage: ${usage.status}`);
    const block = blockOfUsage(usage.windows, Date.now());
    if (block !== null) machines.set(hostId, { block, at: Date.now() });
    return block;
  }

  /** The window behind the error at `seq`; null when it is another error or the plan has room, so money is meant. */
  async function read(threadId: string, seq: number): Promise<Reason | null> {
    const [error] = await bb.sdk.threads.events.list({
      threadId,
      types: ["provider/error"],
      afterSeq: seq - 1,
      order: "asc",
      limit: 1,
    });
    if (error?.type !== "provider/error" || error.seq !== seq || error.data.errorInfo?.category !== "rate-limit") return null;
    const said = error.data.detail ?? error.data.message;
    const before = (await stored(threadId))[seq];
    if (before !== undefined) return { ...before, said };
    const [limits] = await bb.sdk.threads.events.list({
      threadId,
      types: ["provider/rateLimits/updated"],
      beforeSeq: seq,
      order: "desc",
      limit: 1,
    });
    if (limits?.type !== "provider/rateLimits/updated" || limits.data.rateLimits.providerId !== CODEX) return null;
    let block = blockOf(limits.data.rateLimits.windows, error.createdAt);
    if (block === null && Date.now() - error.createdAt <= FRESH_MS) block = await blockOfAccount(threadId);
    if (block === null) return null;
    // bb deletes old limit events, so the window is kept here.
    await store(threadId, seq, block);
    return { ...block, said };
  }

  function blockAt(threadId: string, seq: number): Promise<Reason | null> {
    const key = `${threadId}:${seq}`;
    const settled = known.get(key);
    if (settled !== undefined) return Promise.resolve(settled);
    let task = running.get(key);
    if (task === undefined) {
      task = read(threadId, seq)
        .then((block) => {
          if (known.size >= KEPT) known.delete(known.keys().next().value!);
          known.set(key, block);
          return block;
        })
        .finally(() => running.delete(key));
      running.set(key, task);
    }
    return task;
  }

  async function lastError(threadId: string) {
    const [error] = await bb.sdk.threads.events.list({ threadId, types: ["provider/error"], order: "desc", limit: 1 });
    return error ?? null;
  }

  async function nextOf(threadId: string, failedAt: number): Promise<Next> {
    const [{ status }, queue] = await Promise.all([
      bb.sdk.threads.get({ threadId }),
      bb.sdk.threads.queuedMessages.list({ threadId }),
    ]);
    if (queue.some(({ payload }) => payload.kind === "retry")) return "waiting";
    return status === "error" && Date.now() - failedAt >= DECIDED_MS ? "manual" : "none";
  }

  async function resetOf(threadId: string): Promise<number | null> {
    if ((await bb.sdk.threads.get({ threadId })).providerId !== CODEX) return null;
    const error = await lastError(threadId);
    return error === null ? null : ((await blockAt(threadId, error.seq))?.resetsAt ?? null);
  }

  bb.rpc.register(rpcContract, {
    async limits({ threadId, seqs }) {
      if ((await bb.sdk.threads.get({ threadId })).providerId !== CODEX) return { limits: [] };
      const blocks = await Promise.all(
        seqs.map(async (seq) => {
          const block = await blockAt(threadId, seq).catch((error: unknown) => {
            bb.log.warn(`${threadId}: the limit behind event ${seq} is unknown: ${message(error)}`);
            changedIn(AGAIN_MS, threadId, "unread");
            return null;
          });
          return block === null ? [] : [{ ...block, seq }];
        }),
      );
      const found = blocks.flat();
      if (found.length === 0) return { limits: [] };
      const last = await lastError(threadId);
      const next = last !== null && found.some(({ seq }) => seq === last.seq) ? await nextOf(threadId, last.createdAt) : "none";
      return { limits: found.map((each) => ({ ...each, next: each.seq === last?.seq ? next : ("none" as const) })) };
    },
  });

  bb.rpc.register(
    retryContract,
    {
      async [RETRY_METHOD]({ threadId }) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("the answer took too long")), ANSWER_MS);
        });
        try {
          const resetsAt = await Promise.race([resetOf(threadId), late]);
          if (resetsAt === null || resetsAt <= Date.now()) return { kind: "not-routed" as const };
          return { kind: "blocked" as const, retryAt: Math.ceil(resetsAt) };
        } catch (error) {
          // A thrown error would also stop the retries bb plans without this plugin.
          bb.log.warn(`${threadId}: no reset time for the retry: ${message(error)}`);
          return { kind: "not-routed" as const };
        } finally {
          clearTimeout(timer);
        }
      },
    },
    { experimental_discoverable: true },
  );

  for (const event of ["message.queued", "message.dispatched", "message.cancelled"] as const)
    bb.events.on(event, ({ entry }) => {
      if (entry.payload.kind === "retry") changed(entry.threadId);
    });
  bb.events.on("thread.active", ({ thread }) => {
    if (thread.providerId === CODEX) changed(thread.id);
  });
  bb.events.on("turn.failed", ({ threadId, rateLimits }) => {
    if (rateLimits !== null && rateLimits.providerId !== CODEX) return;
    changedIn(DECIDED_MS + 500, threadId, "failed");
  });
  bb.events.on("thread.deleted", ({ thread }) => bb.storage.kv.delete(storeKey(thread.id)));
  bb.onDispose(() => timers.forEach(clearTimeout));
}
