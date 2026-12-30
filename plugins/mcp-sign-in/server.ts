// Finds MCP servers that wait for a sign-in and runs `claude mcp login` for them. See README.md.
import { stripVTControlCharacters } from "node:util";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const PROVIDER_ID = "claude-code";
const LOGIN_TIMEOUT_MS = 5 * 60_000;
const CHECK_TIMEOUT_MS = 30_000;
const CHECK_TTL_MS = 30_000;

const threadInput = z.object({ threadId: z.string().min(1) }).strict();
const serverInput = threadInput.extend({ server: z.string().min(1) }).strict();
const done = z.object({ ok: z.literal(true) });

const waitingServerSchema = z.object({
  server: z.string(),
  /** Event sequences of the warnings about this server; a timeline row's id ends with one. */
  seqs: z.array(z.number()),
  signingIn: z.boolean(),
  /** The provider's authorization page, once the running login has printed it. */
  url: z.string().nullable(),
  error: z.string().nullable(),
});
export type WaitingServer = z.infer<typeof waitingServerSchema>;

export const rpcContract = defineRpcContract({
  list: {
    input: threadInput,
    output: z.object({ servers: z.array(waitingServerSchema) }),
  },
  signIn: { input: serverInput, output: done },
  cancel: { input: serverInput, output: done },
});

interface Place {
  hostId: string;
  cwd: string;
}
/** A login that may outlive this load of the plugin; kept in kv until it ends. */
interface SavedLogin extends Place {
  server: string;
  terminalId: string;
  startedAt: number;
}
interface Login {
  terminalId: string | null;
  url: string | null;
  error: string | null;
  running: boolean;
  cancelled: boolean;
}

/** `claude mcp get` output → whether the server still waits for a sign-in; null when it doesn't say. */
export function parseNeedsSignIn(output: string): boolean | null {
  const status = /^\s*Status:(.*)$/m.exec(output)?.[1];
  if (status === undefined) return null;
  if (/needs authentication/i.test(status)) return true;
  return /connected/i.test(status) ? false : null;
}

/** The first http(s) URL in raw terminal output; it ends at whitespace or an escape sequence. */
export function parseAuthUrl(raw: string): string | null {
  return /https?:\/\/[^\s\u0007\u001b]+/.exec(raw)?.[0] ?? null;
}

/** What a failed `claude mcp login` said last; a line with a URL is its prompt, not a reason. */
export function failureText(output: string): string {
  const lines = output.split(/[\r\n]+/).map((line) => line.trim());
  const reason =
    lines.find((line) => line.startsWith("Couldn't ")) ??
    lines.filter((line) => line !== "" && !line.includes("://")).at(-1);
  return reason?.slice(0, 200) ?? "The sign-in stopped before it finished.";
}

export default function plugin(bb: BbPluginApi) {
  const lifetime = new AbortController();
  const logins = new Map<string, Login>();
  const checks = new Map<string, { at: number; needed: Promise<boolean> }>();
  /** Threads whose loaded agent started before the sign-in and still lacks the server's tools. */
  const staleThreads = new Set<string>();

  const loginKey = (hostId: string, server: string) => `${hostId}\n${server}`;
  const savedKey = (hostId: string, server: string) =>
    `login:${loginKey(hostId, server)}`;
  const changed = () => bb.realtime.publish("changed", null);

  async function locate(threadId: string): Promise<Place | null> {
    const thread = await bb.sdk.threads.get({ threadId });
    if (thread.providerId !== PROVIDER_ID || thread.environmentId === null)
      return null;
    const environment = await bb.sdk.environments.get({
      environmentId: thread.environmentId,
    });
    return environment.path === null
      ? null
      : { hostId: environment.hostId, cwd: environment.path };
  }

  /** Servers bb warned about in the thread, with the sequences of those warnings. */
  async function warnedServers(
    threadId: string,
  ): Promise<Map<string, number[]>> {
    const rows = await bb.sdk.threads.events.list({
      threadId,
      types: ["provider/warning"],
      order: "desc",
      limit: "100",
    });
    const servers = new Map<string, number[]>();
    for (const row of rows) {
      if (row.type !== "provider/warning") continue;
      const server = row.data.mcpSignIn?.server;
      // A leading dash would reach the CLI as an option.
      if (server === undefined || server.startsWith("-")) continue;
      servers.set(server, [...(servers.get(server) ?? []), row.seq]);
    }
    return servers;
  }

  async function readOutput(terminalId: string): Promise<string> {
    const { chunks } = await bb.sdk.terminals.output({
      terminalId,
      tailBytes: 65_536,
    });
    return Buffer.concat(
      chunks.map((chunk) => Buffer.from(chunk.dataBase64, "base64")),
    ).toString("utf8");
  }

  /** Starts `claude mcp …` in a bb terminal: `claude mcp login` refuses to run without a TTY. */
  async function startClaude(place: Place, args: string[], title: string) {
    const { id } = await bb.sdk.terminals.create({
      cols: 200,
      rows: 50,
      scope: { kind: "host_path", hostId: place.hostId, cwd: place.cwd },
      start: { mode: "argv", argv: ["claude", "mcp", ...args] },
      title,
    });
    return id;
  }

  /** Waits for a terminal to end; null when the plugin unloads first, which leaves it running. */
  async function follow(
    terminalId: string,
    deadline: number,
    onPoll?: () => Promise<void>,
  ): Promise<{
    exitCode: number | null;
    output: string;
    timedOut: boolean;
  } | null> {
    for (;;) {
      if (lifetime.signal.aborted) return null;
      const session = await bb.sdk.terminals.get({ terminalId });
      if (session.status === "exited" || session.status === "disconnected") {
        const output = await readOutput(terminalId).catch(() => "");
        return { exitCode: session.exitCode, output, timedOut: false };
      }
      if (Date.now() >= deadline) {
        await bb.sdk.terminals.close({ terminalId, mode: "force" });
        return { exitCode: null, output: "", timedOut: true };
      }
      await onPoll?.();
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }

  function needsSignIn(place: Place, server: string): Promise<boolean> {
    const key = `${loginKey(place.hostId, server)}\n${place.cwd}`;
    const cached = checks.get(key);
    if (cached !== undefined && Date.now() - cached.at < CHECK_TTL_MS)
      return cached.needed;
    const needed = startClaude(place, ["get", server], `Check ${server}`)
      .then((terminalId) => follow(terminalId, Date.now() + CHECK_TIMEOUT_MS))
      .then(
        // The warning is evidence enough when the check itself says nothing.
        (result) =>
          parseNeedsSignIn(stripVTControlCharacters(result?.output ?? "")) ??
          true,
        (error: unknown) => {
          bb.log.warn(`could not check ${server}: ${String(error)}`);
          return true;
        },
      );
    checks.set(key, { at: Date.now(), needed });
    return needed;
  }

  /** Unloads an idle agent, so its next message starts one that has the new credentials. */
  async function reloadIfIdle(threadId: string): Promise<void> {
    const thread = await bb.sdk.threads.get({ threadId });
    if (thread.status !== "idle" && thread.status !== "error") return;
    const { backgroundTasks } =
      await bb.sdk.threads.experimental_backgroundTasks.list({ threadId });
    if (backgroundTasks.length > 0) return;
    await bb.sdk.threads.stop({ threadId });
    staleThreads.delete(threadId);
  }

  async function reloadThreadsWaitingFor(hostId: string, server: string) {
    const threads = await bb.sdk.threads.list({
      hostId,
      archived: false,
      includeHidden: true,
      limit: 200,
    });
    for (const thread of threads) {
      if (thread.providerId !== PROVIDER_ID) continue;
      if (!(await warnedServers(thread.id)).has(server)) continue;
      staleThreads.add(thread.id);
      await reloadIfIdle(thread.id).catch((error: unknown) =>
        bb.log.warn(`could not reload ${thread.id}: ${String(error)}`),
      );
    }
  }

  /** Starts a login, or picks up `saved`, and sees it through. Does nothing if one is running. */
  async function runLogin(place: Place, server: string, saved?: SavedLogin) {
    const key = loginKey(place.hostId, server);
    if (logins.get(key)?.running) return;
    const login: Login = {
      terminalId: saved?.terminalId ?? null,
      url: null,
      error: null,
      running: true,
      cancelled: false,
    };
    logins.set(key, login);
    changed();
    try {
      const startedAt = saved?.startedAt ?? Date.now();
      const terminalId =
        saved?.terminalId ??
        (await startClaude(place, ["login", server], `Sign in to ${server}`));
      login.terminalId = terminalId;
      await bb.storage.kv.set(savedKey(place.hostId, server), {
        ...place,
        server,
        terminalId,
        startedAt,
      } satisfies SavedLogin);
      const result = await follow(
        terminalId,
        startedAt + LOGIN_TIMEOUT_MS,
        async () => {
          if (login.cancelled)
            await bb.sdk.terminals.close({ terminalId, mode: "force" });
          else if (login.url === null) {
            login.url = parseAuthUrl(await readOutput(terminalId));
            if (login.url !== null) changed();
          }
        },
      );
      if (result === null) return;
      await bb.storage.kv.delete(savedKey(place.hostId, server));
      if (login.cancelled) return;
      if (result.exitCode !== 0) {
        login.error = result.timedOut
          ? "No answer from the browser in 5 minutes."
          : failureText(stripVTControlCharacters(result.output));
        return;
      }
      for (const check of checks.keys())
        if (check.startsWith(`${key}\n`)) checks.delete(check);
      await reloadThreadsWaitingFor(place.hostId, server);
      bb.realtime.publish("signed-in", { server });
    } catch (error) {
      if (lifetime.signal.aborted) return;
      await bb.storage.kv.delete(savedKey(place.hostId, server));
      if (!login.cancelled)
        login.error = error instanceof Error ? error.message : String(error);
    } finally {
      login.running = false;
      login.url = null;
      if (!lifetime.signal.aborted) changed();
    }
  }

  /** The thread's place, after checking that bb really warned about this server there. */
  async function requireWarned(threadId: string, server: string) {
    const place = await locate(threadId);
    if (place === null || !(await warnedServers(threadId)).has(server))
      throw new Error(`${server} is not waiting for a sign-in in this thread`);
    return place;
  }

  bb.rpc.register(rpcContract, {
    async list({ threadId }) {
      const place = await locate(threadId);
      if (place === null) return { servers: [] };
      const servers = await Promise.all(
        [...(await warnedServers(threadId))].map(
          async ([server, seqs]): Promise<WaitingServer | null> => {
            const login = logins.get(loginKey(place.hostId, server));
            if (!login?.running && !(await needsSignIn(place, server)))
              return null;
            return {
              server,
              seqs,
              signingIn: login?.running ?? false,
              url: login?.url ?? null,
              error: login?.error ?? null,
            };
          },
        ),
      );
      return { servers: servers.filter((entry) => entry !== null) };
    },
    async signIn({ threadId, server }) {
      const place = await requireWarned(threadId, server);
      void runLogin(place, server);
      return { ok: true as const };
    },
    async cancel({ threadId, server }) {
      const place = await requireWarned(threadId, server);
      const login = logins.get(loginKey(place.hostId, server));
      if (login?.running) {
        login.cancelled = true;
        if (login.terminalId !== null)
          await bb.sdk.terminals.close({
            terminalId: login.terminalId,
            mode: "force",
          });
      }
      return { ok: true as const };
    },
  });

  // A reload or a bb restart leaves the login's terminal alone; pick it up again.
  bb.background.service("resume-logins", {
    async start() {
      for (const key of await bb.storage.kv.list("login:")) {
        const saved = await bb.storage.kv.get<SavedLogin>(key);
        if (saved)
          void runLogin(
            { hostId: saved.hostId, cwd: saved.cwd },
            saved.server,
            saved,
          );
      }
    },
  });

  bb.events.on("thread.idle", async ({ thread }) => {
    if (staleThreads.has(thread.id)) await reloadIfIdle(thread.id);
  });

  bb.events.on("thread.deleted", ({ thread }) => {
    staleThreads.delete(thread.id);
  });

  bb.onDispose(() => lifetime.abort());
}
