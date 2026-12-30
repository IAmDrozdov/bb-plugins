// Keeps the two browsers running, shows their screens to the page in bb and carries agents' requests for help. See README.md.
import { cliCommand, defineCli, defineRpcContract, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { homedir } from "node:os";
import { z } from "zod";
import { BROWSER_IDS, browserIdSchema, browserOf, isAt, NO_SITES, parseLinks, parseSites, parseWindows, type BrowserId } from "./browsers";
import { connectCdp } from "./cdp";
import { createChrome, realMachine, type Chrome } from "./chrome";
import { foldersOf, isInside, isSite, ownerOf } from "./links";
import { inputSchema, type ScreenMessage } from "./protocol";
import { openScreen, type Screen } from "./screen";
import { LANGUAGES, stringsFor } from "./strings";
import { createViewers } from "./viewers";

const CHANGED = "changed";
const HELP = "help";
const KEEP_EVERY_MS = 15_000;
const PUSH = "push-notifications";

const helpSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  browser: browserIdSchema,
  tab: z.string().nullable(),
  why: z.string(),
  at: z.number(),
});
type Help = z.infer<typeof helpSchema>;
const stateSchema = z.object({
  browsers: z.array(z.object({ id: browserIdSchema, name: z.string(), mode: z.enum(["agent", "signin"]).nullable() })),
  help: z.array(helpSchema),
});
export type State = z.infer<typeof stateSchema>;
const browserInput = z.object({ browser: browserIdSchema }).strict();
const done = z.object({ ok: z.literal(true) });
const place = z.object({ browser: browserIdSchema, tab: z.string().max(100) });
export type Place = z.infer<typeof place>;

export const rpcContract = defineRpcContract({
  state: {
    input: z.null(),
    output: stateSchema,
  },
  /** Back to the ordinary mode, or up again after it was closed. */
  start: { input: browserInput, output: done },
  helpDone: { input: z.object({ id: z.string() }).strict(), output: done },
  /** The user takes a request away; the agent hears nothing. */
  helpDrop: { input: z.object({ id: z.string() }).strict(), output: done },
  /** A link from a chat → its tab. `was` is the tab it had: that one again while it is open, a new one instead when another browser is asked for. */
  openLink: {
    input: z.object({ url: z.url({ protocol: /^https?$/ }).max(4_000), threadId: z.string(), browser: browserIdSchema.optional(), was: place.optional() }).strict(),
    output: place,
  },
  closeLink: { input: place.strict(), output: done },
});

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createPlugin(makeChrome: (dataDir: string, keepsWindow: (id: BrowserId) => Promise<boolean>) => Chrome) {
  return async function plugin(bb: BbPluginApi) {
    const settings = bb.settings.define({
      enabled: { type: "boolean", label: "Keep the browsers running", default: false },
      language: { type: "select", label: "Language", options: [...LANGUAGES], experimental_optionLabels: { en: "English", ru: "Русский" }, default: "en" },
      sites: {
        type: "string",
        label: "Sites to sign in to by hand (JSON)",
        experimental_multiline: true,
        experimental_schema: z.string().refine((value) => parseSites(value) !== null, 'Expected JSON like {"work":["https://…"],"personal":["https://…"]}'),
        default: NO_SITES,
      },
      windows: {
        type: "string",
        label: "Browsers with a window of their own, by commas: work, personal. For a site that refuses one without a window",
        experimental_schema: z.string().refine((value) => parseWindows(value) !== null, "Expected work, personal, both by a comma, or nothing"),
        default: "",
      },
      openLinks: { type: "boolean", label: "Open links from chats in these browsers, beside the chat", default: false },
      links: {
        type: "string",
        label: "Whose link it is (JSON): addresses by browser",
        experimental_multiline: true,
        experimental_schema: z.string().refine((value) => parseLinks(value) !== null, 'Expected JSON like {"work":["github.com/acme"],"personal":["github.com/me"]}'),
        default: NO_SITES,
      },
      workFolders: { type: "string", label: "Project folders whose other links open in the work browser, by commas", default: "" },
      accounts: { type: "string", label: "Which account belongs to which site (a note for agents)", experimental_multiline: true, default: "" },
    });
    const chrome = makeChrome(bb.server.experimental_dataDir, async (id) => (parseWindows((await settings.get()).windows) ?? []).includes(id));
    const changed = () => bb.realtime.publish(CHANGED, null);
    const words = async () => stringsFor((await settings.get()).language);

    let wake = () => {};
    settings.onChange(() => wake());
    bb.background.service("keep-running", {
      async start(signal) {
        while (!signal.aborted) {
          if ((await settings.get()).enabled)
            for (const id of BROWSER_IDS)
              await chrome.ensure(browserOf(id)).then((started) => started && changed(), (error: unknown) => bb.log.warn(`${id}: ${message(error)}`));
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, KEEP_EVERY_MS);
            wake = () => (clearTimeout(timer), resolve());
            signal.addEventListener("abort", wake, { once: true });
          });
        }
      },
    });

    // Requests for help: one write at a time, or two quick ones lose one.
    let writing: Promise<unknown> = Promise.resolve();
    const readHelp = async (): Promise<Help[]> => z.array(helpSchema).catch([]).parse(await bb.storage.kv.get<unknown>(HELP));
    function editHelp(edit: (list: Help[]) => Help[]): Promise<void> {
      const next = writing.then(async () => {
        const list = await readHelp();
        const edited = edit(list);
        if (edited.length === list.length && edited.every((item, index) => item === list[index])) return;
        await bb.storage.kv.set(HELP, edited);
        changed();
      });
      writing = next.catch(() => undefined);
      return next;
    }
    const forget = (threadId: string) => editHelp((list) => list.filter((item) => item.threadId !== threadId));
    bb.events.on("thread.archived", ({ thread }) => forget(thread.id));
    bb.events.on("thread.deleted", ({ thread }) => forget(thread.id));

    /** A link's first tab → where the link is now: the page in bb keeps the first one. */
    const moved = new Map<string, Place>();
    const nowAt = (was: Place): Place => moved.get(was.tab) ?? was;
    async function onPort<T>(id: BrowserId, work: (call: Awaited<ReturnType<typeof connectCdp>>["call"]) => Promise<T>): Promise<T> {
      const cdp = await connectCdp(browserOf(id).port);
      try {
        return await work(cdp.call);
      } finally {
        cdp.close();
      }
    }
    const closeTab = ({ browser, tab }: Place) => onPort(browser, (call) => call("Target.closeTarget", { targetId: tab })).then(() => undefined, () => undefined);
    async function browserFor(url: string, threadId: string): Promise<BrowserId> {
      const { links, workFolders } = await settings.get();
      const owner = ownerOf(url, parseLinks(links) ?? { work: [], personal: [] });
      const folders = foldersOf(workFolders, homedir());
      if (owner !== null || folders.length === 0) return owner ?? "personal";
      const { projectId } = await bb.sdk.threads.get({ threadId });
      const project = (await bb.sdk.projects.list({ includePersonal: true })).find(({ id }) => id === projectId);
      return project?.sources.some(({ path }) => path && isInside(path, folders)) ? "work" : "personal";
    }

    /** Requests being answered: a second press, from another device too, must not send the agent on twice. */
    const answering = new Set<string>();

    bb.rpc.register(rpcContract, {
      async state() {
        const [states, help] = await Promise.all([chrome.states(), readHelp()]);
        return { browsers: states.map(({ browser: { id, name }, mode }) => ({ id, name, mode })), help };
      },
      async start({ browser }) {
        // The page may be behind: a browser that agents use already is left alone.
        if ((await chrome.running(browserOf(browser)))?.mode !== "agent") await chrome.restart(browserOf(browser), "agent");
        changed();
        return { ok: true as const };
      },
      async helpDone({ id }) {
        if (answering.has(id)) return { ok: true as const };
        answering.add(id);
        try {
          const item = (await readHelp()).find((help) => help.id === id);
          if (item === undefined) return { ok: true as const };
          // The agent's own words stay out: this message carries the user's name.
          const t = await words();
          const text = t.goOn(t.names[item.browser]);
          await bb.sdk.threads.send({ threadId: item.threadId, mode: "auto", input: [{ type: "text", text, mentions: [] }] });
          await editHelp((list) => list.filter((help) => help.id !== id));
          return { ok: true as const };
        } finally {
          answering.delete(id);
        }
      },
      async helpDrop({ id }) {
        await editHelp((list) => list.filter((help) => help.id !== id));
        return { ok: true as const };
      },
      async openLink({ url, threadId, browser: asked, was }) {
        if (!isSite(url, "")) throw new Error("Not a site of the internet");
        const before = was === undefined ? null : nowAt(was);
        const browser = asked ?? before?.browser ?? (await browserFor(url, threadId));
        const now = await onPort(browser, async (call) => {
          if (before !== null && before.browser === browser) {
            const { targetInfos } = (await call("Target.getTargets")) as { targetInfos: { targetId: string }[] };
            if (targetInfos.some(({ targetId }) => targetId === before.tab)) return before;
          }
          const { targetId } = (await call("Target.createTarget", { url, background: true })) as { targetId: string };
          await chrome.hide(browserOf(browser));
          return { browser, tab: targetId };
        });
        if (was !== undefined && before !== null && now.tab !== before.tab) {
          moved.set(was.tab, now);
          if (before.browser !== browser) await closeTab(before);
        }
        return now;
      },
      async closeLink(was) {
        await closeTab(nowAt(was));
        moved.delete(was.tab);
        return { ok: true as const };
      },
    });

    const viewers = createViewers();
    bb.http.experimental_websocket("/screen", ({ url }) => {
      const browser = browserIdSchema.safeParse(url.searchParams.get("browser"));
      let screen: Promise<Screen> | null = null;
      return {
        onOpen(socket) {
          const send = (out: ScreenMessage) => {
            if (socket.readyState === 1) socket.send(JSON.stringify(out));
          };
          if (!browser.success) return socket.close(1008, "Unknown browser");
          screen = (async () => {
            const cdp = await connectCdp(browserOf(browser.data).port);
            cdp.onClose(() => socket.readyState === 1 && socket.close(1012, "Chrome closed"));
            return await openScreen(cdp, send, {
              wanted: url.searchParams.get("tab"),
              only: url.searchParams.has("only"),
              words: await words(),
              onOpened: () => void chrome.hide(browserOf(browser.data)),
              viewers,
            });
          })();
          screen.catch(async () => {
            send({ t: "error", message: (await words()).notRunning });
            if (socket.readyState === 1) socket.close(1013, "Chrome is not running");
          });
        },
        async onMessage(_socket, data) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
          } catch {
            return;
          }
          const input = inputSchema.safeParse(parsed);
          if (input.success) await (await screen?.catch(() => null))?.input(input.data);
        },
        async onClose() {
          await (await screen?.catch(() => null))?.close();
        },
      };
    });

    const browserOption = { type: "enum", values: BROWSER_IDS, required: true, description: "work or personal" } as const;

    async function tabFor(id: BrowserId, address: string | undefined): Promise<string | null> {
      const cdp = await connectCdp(browserOf(id).port);
      try {
        const { targetInfos } = (await cdp.call("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string }[] };
        const pages = targetInfos.filter(({ type }) => type === "page");
        return (address === undefined ? undefined : pages.find(({ url }) => isAt(url, address)))?.targetId ?? null;
      } finally {
        cdp.close();
      }
    }

    bb.cli.register(
      defineCli({
        name: "agent-browser",
        summary: "The two Chrome browsers of the agents: state, sign-in pages, help from the user",
        commands: {
          status: cliCommand({
            summary: "How each browser runs, its port, which account belongs to which site, and open requests for help",
            async run() {
              const states = await chrome.states();
              const lines = states.map(({ browser, mode }) => `${browser.id}\t${mode === null ? "closed" : mode === "agent" ? `http://127.0.0.1:${browser.port}` : "open for sign-in, agents cannot use it"}`);
              const help = (await readHelp()).map((item) => `waits for the user: ${item.browser}, ${item.threadId}, ${item.why}`);
              const accounts = (await settings.get()).accounts.trim();
              return { exitCode: 0, stdout: [...lines, ...(accounts === "" ? [] : [accounts]), ...help].join("\n") };
            },
          }),
          ask: cliCommand({
            summary: "Ask the user to sign in or pass a check in a browser; they do it from bb, on a phone too",
            options: {
              browser: browserOption,
              why: { type: "string", required: true, description: "What the user has to do, one short sentence in their language, up to 140 characters" },
              url: { type: "string", description: "Address of the open tab to show them, or its beginning" },
            },
            async run({ options }, ctx) {
              const threadId = ctx.threadId;
              if (threadId === undefined || threadId === null) throw new PluginCliError("No thread to answer to", { code: "no_thread", hint: "Run it from a bb thread." });
              const browser = browserIdSchema.parse(options.browser);
              const why = options.why.replace(/\s+/g, " ").trim().slice(0, 140);
              const mode = (await chrome.running(browserOf(browser)))?.mode;
              if (mode === undefined) throw new PluginCliError(`The ${browser} browser is not running`, { code: "not_running", hint: "See `bb agent-browser status`." });
              // Open for sign-in, it has no port to ask: the user acts in its window on the Mac.
              const tab = mode === "agent" ? await tabFor(browser, options.url) : null;
              await editHelp((list) => [...list.filter((item) => item.threadId !== threadId || item.browser !== browser), { id: crypto.randomUUID(), threadId, browser, tab, why, at: Date.now() }]);
              await bb.sdk.plugins
                .callRpc({ pluginId: PUSH, method: "notifications.send", input: { title: (await words()).push, body: why, threadId }, outputSchema: z.unknown() })
                .catch((error: unknown) => bb.log.warn(`Notification: ${message(error)}`));
              return { exitCode: 0, stdout: "Asked. End your turn now: when the user is done, bb sends a message to this thread." };
            },
          }),
          withdraw: cliCommand({
            summary: "Take back this thread's request to the user, for when they answered in the chat",
            options: { browser: browserOption },
            async run({ options }, ctx) {
              await editHelp((list) => list.filter((item) => item.threadId !== ctx.threadId || item.browser !== options.browser));
              return { exitCode: 0, stdout: "Taken back" };
            },
          }),
          "open-sites": cliCommand({
            summary: "Open the sites from the plugin's settings for the user to sign in to on the live screen",
            options: {
              browser: browserOption,
              "without-port": { type: "boolean", description: "Open them in an ordinary Chrome window on the Mac instead, for a site that refuses a browser agents can use. `restart` ends it" },
            },
            async run({ options }) {
              const browser = browserIdSchema.parse(options.browser);
              const sites = parseSites((await settings.get()).sites)?.[browser] ?? [];
              if (sites.length === 0) throw new PluginCliError(`No sites for the ${browser} browser`, { code: "no_sites", hint: "Set them with `bb plugin config agent-browsers set sites <json>`." });
              if (options["without-port"] === true) await chrome.restart(browserOf(browser), "signin", sites);
              else {
                await chrome.ensure(browserOf(browser));
                if ((await chrome.running(browserOf(browser)))?.mode === "signin") throw new PluginCliError(`The ${browser} browser is open in a window for sign-in`, { code: "signing_in", hint: `When the user is done, run \`bb agent-browser restart --browser ${browser}\` first.` });
                await onPort(browser, (call) => Promise.all(sites.map((url) => call("Target.createTarget", { url, background: true }))));
                await chrome.hide(browserOf(browser));
              }
              changed();
              return { exitCode: 0, stdout: `Opened ${sites.length} sites` };
            },
          }),
          restart: cliCommand({
            summary: "Close a browser and start it for agents again; sign-ins stay",
            options: { browser: browserOption },
            async run({ options }) {
              await chrome.restart(browserOf(browserIdSchema.parse(options.browser)), "agent");
              changed();
              return { exitCode: 0, stdout: "Running" };
            },
          }),
        },
      }),
    );
  };
}

export default createPlugin((dataDir, keepsWindow) => createChrome(realMachine(dataDir), keepsWindow));
