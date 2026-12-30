import { mkdtemp, mkdir, readFile, rm, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addressOf, browserOf, firstPreferences, isAt, NO_SITES, openArguments, parseSites, parseWindows, profileOf } from "../browsers";
import { createChrome, type Machine } from "../chrome";
import { stringsFor } from "../strings";
import { typedBetween } from "../typed";

describe("settings and addresses", () => {
  it("reads the sites by browser and refuses what is not a web address", () => {
    expect(parseSites(NO_SITES)).toEqual({ work: [], personal: [] });
    expect(parseSites('{"work":["https://acme.test/login"]}')).toEqual({ work: ["https://acme.test/login"], personal: [] });
    for (const bad of ["", "[]", '{"work":["file:///etc/hosts"]}', '{"work":["--headless"]}', '{"other":[]}']) expect(parseSites(bad)).toBeNull();
  });

  it("finds the asked page and not one on a site that begins alike", () => {
    expect(isAt("https://acme.test/login?next=1", "https://acme.test/login")).toBe(true);
    expect(isAt("https://acme.test/login", "https://acme.test")).toBe(true);
    for (const other of ["https://acme.test.other.test/login", "http://acme.test/login", "https://acme.test/", "about:blank"]) expect(isAt(other, "https://acme.test/login")).toBe(false);
    expect(isAt("https://acme.test/", "acme")).toBe(false);
  });

  it("completes a typed address and never opens a file or a script", () => {
    expect(addressOf(" acme.test/a ")).toBe("https://acme.test/a");
    expect(addressOf("http://localhost:3000")).toBe("http://localhost:3000/");
    for (const bad of ["", "file:///etc/hosts", "javascript:alert(1)", "просто слова"]) expect(addressOf(bad)).toBeNull();
  });

  it("listens on the port and has no window only for agents", () => {
    const work = browserOf("work");
    const agent = openArguments(work, "/p", "agent");
    expect(agent).toContain("--remote-debugging-port=9333");
    expect(agent.slice(0, 2)).toEqual(["-g", "-j"]);
    expect(agent).toContain("--restore-last-session");
    expect(agent).toContain("--headless=new");
    expect(openArguments(work, "/p", "agent", [], true).join(" ")).not.toContain("--headless");
    const signin = openArguments(work, "/p", "signin", ["https://acme.test/"]);
    expect(signin.join(" ")).not.toMatch(/remote-debugging|headless| -j/);
    expect(signin.at(-1)).toBe("https://acme.test/");
  });
});

describe("the setting for windows", () => {
  it("reads the browsers and refuses another name", () => {
    expect(parseWindows("")).toEqual([]);
    expect(parseWindows(" work, personal ")).toEqual(["work", "personal"]);
    expect(parseWindows("work, other")).toBeNull();
  });
});

describe("the list for the user", () => {
  it("counts in English and in Russian", () => {
    expect([1, 2].map(stringsFor("en").tasks)).toEqual(["1 task for you", "2 tasks for you"]);
    expect([1, 2, 5, 11, 21, 112].map(stringsFor("ru").tasks)).toEqual(["1 дело для тебя", "2 дела для тебя", "5 дел для тебя", "11 дел для тебя", "21 дело для тебя", "112 дел для тебя"]);
  });
});

describe("typing", () => {
  it("turns an edit into characters to erase and to add", () => {
    expect(typedBetween("", "a")).toEqual({ erase: 0, text: "a" });
    expect(typedBetween("abc", "ab")).toEqual({ erase: 1, text: "" });
    expect(typedBetween("teh", "the ")).toEqual({ erase: 2, text: "he " });
    expect(typedBetween("да👍", "да")).toEqual({ erase: 1, text: "" });
  });
});

describe("starting and stopping", () => {
  let dataDir: string;
  /** pid → command line of the made-up processes. */
  let processes: Map<number, string>;
  let opened: string[][];
  let hidden: string[];
  const work = browserOf("work");
  const lock = () => join(profileOf(dataDir, "work"), "SingletonLock");
  const make = (over: Partial<Machine> = {}, keepsWindow?: (id: string) => Promise<boolean>) =>
    createChrome({
      platform: "darwin",
      dataDir,
      async run(program, args) {
        if (program === "/bin/ps") return processes.get(Number(args.at(-1))) ?? Promise.reject(new Error("gone"));
        if (program === "/usr/bin/osascript") {
          hidden.push(args.at(-1)!);
          return "";
        }
        opened.push(args);
        processes.set(77, args.slice(args.indexOf("--args") + 1).join(" "));
        await symlink("mac-77", lock());
        return "";
      },
      signal(pid) {
        processes.delete(pid);
        void unlink(lock());
      },
      answers: async (port) => [...processes.values()].some((command) => command.includes(`--remote-debugging-port=${port}`)),
      sleep: () => new Promise((resolve) => setTimeout(resolve, 1)),
      ...over,
    }, keepsWindow);
  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "agent-browsers-"));
    processes = new Map();
    opened = [];
    hidden = [];
  });
  afterEach(() => rm(dataDir, { recursive: true, force: true }));

  it("starts once for two callers, with Chrome's own account off", async () => {
    const chrome = make();
    await Promise.all([chrome.ensure(work), chrome.ensure(work)]);
    expect(opened).toHaveLength(1);
    expect(await chrome.running(work)).toEqual({ pid: 77, mode: "agent" });
    expect(await readFile(join(profileOf(dataDir, "work"), "Default", "Preferences"), "utf8")).toBe(firstPreferences(work));
  });

  it("keeps a window for the browser that is asked to have one", async () => {
    const chrome = make({}, async (id) => id === "work");
    await chrome.ensure(work);
    expect(opened[0]!.join(" ")).not.toContain("--headless");
    expect(hidden).toHaveLength(1);
    expect(hidden[0]).toContain("Identifier(77).hide");
    await chrome.ensure(browserOf("personal")).catch(() => undefined);
    expect(hidden).toHaveLength(1);
  });

  it("does not take a reused pid for the browser", async () => {
    await mkdir(profileOf(dataDir, "work"), { recursive: true });
    await symlink("mac-42", lock());
    processes.set(42, "/usr/bin/vim notes.txt");
    expect(await make().running(work)).toBeNull();
  });

  it("goes to sign-in without the port and back, and leaves sign-in alone meanwhile", async () => {
    const chrome = make();
    await chrome.ensure(work);
    await chrome.restart(work, "signin", ["https://acme.test/"]);
    expect((await chrome.running(work))?.mode).toBe("signin");
    await chrome.ensure(work);
    expect(opened).toHaveLength(2);
    await chrome.restart(work, "agent");
    expect((await chrome.running(work))?.mode).toBe("agent");
  });

  it("refuses a port that another program holds", async () => {
    await expect(make({ answers: async () => true }).ensure(work)).rejects.toThrow("Port 9333 is taken");
    expect(opened).toHaveLength(0);
  });
});
