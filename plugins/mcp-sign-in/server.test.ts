import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin, { failureText, parseAuthUrl, parseNeedsSignIn } from "./server";

const NEEDS_AUTH = "tracker:\n  Status: ! Needs authentication\n  Type: http\n";
const CONNECTED = "tracker:\n  Status: ✔ Connected\n  Type: http\n";
const AUTH_URL = "https://auth.test/authorize?state=s";

type Status = "idle" | "active";
interface Setup {
  threads?: Record<
    string,
    { status: Status; warned?: boolean; tasks?: number; providerId?: string }
  >;
  check?: string;
  login?: { exitCode: number; output: string } | "waits";
}

function setup({
  threads = { t1: { status: "idle" } },
  check = NEEDS_AUTH,
  login = { exitCode: 0, output: "" },
}: Setup = {}) {
  const state = { check, threads };
  const terminals = new Map<
    string,
    { argv: string[]; output: string; exitCode: number | null; open: boolean }
  >();
  const stopped: string[] = [];
  const thread = (id: string) =>
    makeThreadResponse({
      id,
      status: state.threads[id]!.status,
      providerId: state.threads[id]!.providerId ?? "claude-code",
      environmentId: "env1",
    });
  const sdk = {
    threads: {
      get: async ({ threadId }: { threadId: string }) => thread(threadId),
      list: async () => Object.keys(state.threads).map(thread),
      stop: async ({ threadId }: { threadId: string }) => {
        stopped.push(threadId);
      },
      events: {
        list: async ({ threadId }: { threadId: string }) =>
          state.threads[threadId]!.warned === false
            ? []
            : [
                { seq: 621, data: { mcpSignIn: { server: "tracker" } } },
                { seq: 300, data: { summary: "Bash was denied" } },
                { seq: 8, data: { mcpSignIn: { server: "tracker" } } },
              ].map((row) => ({ type: "provider/warning", ...row })),
      },
      experimental_backgroundTasks: {
        list: async ({ threadId }: { threadId: string }) => ({
          backgroundTasks: Array(state.threads[threadId]!.tasks ?? 0).fill({}),
        }),
      },
    },
    environments: { get: async () => ({ hostId: "h1", path: "/repo" }) },
    terminals: {
      create: async ({ start }: { start: { argv: string[] } }) => {
        const id = `term${terminals.size + 1}`;
        const isLogin = start.argv[2] === "login";
        const waits = isLogin && login === "waits";
        terminals.set(id, {
          argv: start.argv,
          open: waits,
          exitCode: waits ? null : isLogin ? (login as any).exitCode : 0,
          output: waits
            ? `visit:\n  \u001b]8;;${AUTH_URL}\u0007link`
            : isLogin
              ? (login as any).output
              : state.check,
        });
        return { id };
      },
      get: async ({ terminalId }: { terminalId: string }) => {
        const { open, exitCode } = terminals.get(terminalId)!;
        return { status: open ? "running" : "exited", exitCode };
      },
      output: async ({ terminalId }: { terminalId: string }) => ({
        chunks: [
          {
            seq: 1,
            dataBase64: Buffer.from(terminals.get(terminalId)!.output).toString(
              "base64",
            ),
          },
        ],
      }),
      close: async ({ terminalId }: { terminalId: string }) => {
        terminals.get(terminalId)!.open = false;
      },
    },
  };
  const { bb, harness } = createFakePluginHost({
    pluginId: "mcp-sign-in",
    sdk: sdk as never,
  });
  plugin(bb);
  const call = (method: string, server?: string, threadId = "t1") =>
    harness.behavior.callRpc(
      method,
      server === undefined ? { threadId } : { threadId, server },
    ) as Promise<any>;
  const logins = () =>
    [...terminals.values()].filter(({ argv }) => argv[2] === "login");
  const signals = (channel: string) =>
    harness.realtimeSignals.filter((signal) => signal.channel === channel);
  dispose = () => harness.lifecycle.dispose();
  return { state, terminals, harness, call, logins, stopped, signals };
}

let dispose: () => Promise<unknown> = async () => {};
afterEach(() => dispose());

describe("parsing", () => {
  it("reads the status line and nothing else", () => {
    expect(parseNeedsSignIn(NEEDS_AUTH)).toBe(true);
    expect(parseNeedsSignIn(CONNECTED)).toBe(false);
    expect(parseNeedsSignIn("  Status: ✗ Failed\n")).toBeNull();
    expect(parseNeedsSignIn("")).toBeNull();
  });
  it("cuts the URL at the escape sequence", () => {
    expect(parseAuthUrl(`x \u001b]8;;${AUTH_URL}\u0007${AUTH_URL}`)).toBe(
      AUTH_URL,
    );
  });
});

describe("list", () => {
  it("offers a warned server that still needs a sign-in", async () => {
    expect(await setup().call("list")).toEqual({
      servers: [
        {
          server: "tracker",
          seqs: [621, 8],
          signingIn: false,
          url: null,
          error: null,
        },
      ],
    });
  });
  it("hides a server that was signed in elsewhere", async () => {
    expect(await setup({ check: CONNECTED }).call("list")).toEqual({
      servers: [],
    });
  });
  it("keeps the button when the check says nothing", async () => {
    const { servers } = await setup({ check: "" }).call("list");
    expect(servers).toHaveLength(1);
  });
  it("ignores other providers", async () => {
    const { call } = setup({
      threads: { t1: { status: "idle", providerId: "codex" } },
    });
    expect(await call("list")).toEqual({ servers: [] });
  });
});

describe("signIn", () => {
  it("logs in and reloads every idle agent that lacks the server", async () => {
    const { state, harness, call, logins, stopped, signals } = setup({
      threads: {
        t1: { status: "idle" },
        busy: { status: "active" },
        tasks: { status: "idle", tasks: 1 },
        other: { status: "idle", warned: false },
      },
    });
    await call("list");
    state.check = CONNECTED;
    await call("signIn", "tracker");
    await vi.waitFor(() => expect(signals("signed-in")).toHaveLength(1));
    expect(logins().map(({ argv }) => argv)).toEqual([
      ["claude", "mcp", "login", "tracker"],
    ]);
    expect(stopped).toEqual(["t1"]);
    expect(await call("list")).toEqual({ servers: [] });

    state.threads.busy!.status = "idle";
    await harness.behavior.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "busy" }),
      lastAssistantText: null,
    });
    await vi.waitFor(() => expect(stopped).toEqual(["t1", "busy"]));
  });
  it("shows the page link while waiting, starts once, and cancels", async () => {
    const { call, logins, stopped } = setup({ login: "waits" });
    await Promise.all([call("signIn", "tracker"), call("signIn", "tracker")]);
    await vi.waitFor(async () =>
      expect((await call("list")).servers[0]).toMatchObject({
        signingIn: true,
        url: AUTH_URL,
      }),
    );
    expect(logins()).toHaveLength(1);
    await call("cancel", "tracker");
    await vi.waitFor(async () =>
      expect((await call("list")).servers[0]).toMatchObject({
        signingIn: false,
        url: null,
        error: null,
      }),
    );
    expect(logins()[0]!.open).toBe(false);
    expect(stopped).toEqual([]);
  });
  it("reports a failed login and leaves the agent alone", async () => {
    const message = `Couldn't complete authentication for "tracker": denied.`;
    const { call, stopped } = setup({
      login: { exitCode: 1, output: `Starting…\r\n${message}\r\n` },
    });
    await call("signIn", "tracker");
    await vi.waitFor(async () =>
      expect((await call("list")).servers[0].error).toBe(message),
    );
    expect(stopped).toEqual([]);
  });
  it("names the last line of another failure, but never the sign-in address", () => {
    expect(failureText("Starting…\r\nerror: unknown command 'login'\r\n\r\n")).toBe("error: unknown command 'login'");
    expect(failureText(`Visit ${AUTH_URL}\r\n`)).toBe("The sign-in stopped before it finished.");
    expect(failureText("")).toBe("The sign-in stopped before it finished.");
  });
  it("survives a plugin reload in the middle of a login", async () => {
    const { state, terminals, harness, call, logins, stopped } = setup({
      login: "waits",
    });
    await call("signIn", "tracker");
    await vi.waitFor(async () =>
      expect((await call("list")).servers[0].url).toBe(AUTH_URL),
    );
    const { harness: reloaded } = await harness.lifecycle.reload(plugin);
    dispose = () => reloaded.lifecycle.dispose();
    expect(logins()[0]!.open).toBe(true);

    reloaded.behavior.runService("resume-logins");
    await vi.waitFor(async () => {
      const { servers } = (await reloaded.behavior.callRpc("list", {
        threadId: "t1",
      })) as any;
      expect(servers[0]).toMatchObject({ signingIn: true, url: AUTH_URL });
    });
    state.check = CONNECTED;
    Object.assign(
      [...terminals.values()].find(({ argv }) => argv[2] === "login")!,
      { open: false, exitCode: 0 },
    );
    await vi.waitFor(() => expect(stopped).toEqual(["t1"]));
    expect(logins()).toHaveLength(1);
  });
  it("refuses a server bb did not warn about", async () => {
    const { call, logins } = setup();
    await expect(call("signIn", "evil")).rejects.toThrow();
    expect(logins()).toEqual([]);
  });
});
