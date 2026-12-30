// The two browsers, how they start, and what their settings hold. No side effects.
import { join } from "node:path";
import { z } from "zod";

export const BROWSER_IDS = ["work", "personal"] as const;
export const browserIdSchema = z.enum(BROWSER_IDS);
export type BrowserId = z.infer<typeof browserIdSchema>;
export interface Browser {
  id: BrowserId;
  name: string;
  /** Where the browser listens for the agents' tools, on this machine only. */
  port: number;
  /** Of its window, as Chrome keeps it: a signed ARGB number. */
  color: number;
}
export const BROWSERS: readonly Browser[] = [
  { id: "work", name: "Work", port: 9333, color: 0xff1a73e8 | 0 },
  { id: "personal", name: "Personal", port: 9334, color: 0xff34a853 | 0 },
];
export const browserOf = (id: BrowserId): Browser => BROWSERS.find((browser) => browser.id === id)!;

const siteList = z.array(z.url({ protocol: /^https?$/ })).max(60).default([]);
const sitesSchema = z.object({ work: siteList, personal: siteList }).strict();
export type Sites = z.infer<typeof sitesSchema>;
const linksSchema = z.object({ work: z.array(z.string().min(3)).default([]), personal: z.array(z.string().min(3)).default([]) }).strict();
/** The setting with the addresses whose links belong to one browser; null when it is not valid. */
export function parseLinks(text: string): z.infer<typeof linksSchema> | null {
  try {
    return linksSchema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}
export const NO_SITES = '{"work":[],"personal":[]}';

/** The setting with the sites to sign in to → lists by browser; null when it is not valid. */
export function parseSites(text: string): Sites | null {
  try {
    return sitesSchema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

export const profileOf = (dataDir: string, id: BrowserId): string => join(dataDir, "agent-browsers", id);

/** Chrome's own account stays off: a work account must not turn the profile into a managed one. The color tells the two windows apart. */
export const firstPreferences = ({ color }: Browser): string =>
  JSON.stringify({
    signin: { allowed: false, allowed_on_next_startup: false },
    browser: { theme: { user_color2: color, color_variant2: 1 } },
    extensions: { theme: { id: "user_color_theme_id" } },
  });

export type Mode = "agent" | "signin";

/** `agent` listens on the port, without a window unless one is asked for; `signin` is an ordinary window without the port. */
export function openArguments(browser: Browser, profile: string, mode: Mode, urls: readonly string[] = [], window = false): string[] {
  return [
    ...(mode === "agent" ? ["-g", "-j"] : []),
    "-n",
    "-a",
    "Google Chrome",
    "--args",
    `--user-data-dir=${profile}`,
    "--use-mock-keychain",
    "--password-store=basic",
    "--no-first-run",
    "--no-default-browser-check",
    "--hide-crash-restore-bubble",
    // Many sites keep a sign-in only until Chrome quits. With this one it outlives a restart and a crash.
    "--restore-last-session",
    "--window-size=1280,900",
    // With a window, every new tab of an agent would bring Chrome to the front of the user's screen.
    ...(mode === "agent" && !window ? ["--headless=new", "--screen-info={1440x900}"] : []),
    // A covered window keeps drawing: agents and the page in bb look at it.
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    ...(mode === "agent" ? [`--remote-debugging-port=${browser.port}`] : []),
    ...urls,
  ];
}

/** Is the open page at the asked address, or under it? The site has to be the same one, not one that begins alike. */
export function isAt(open: string, asked: string): boolean {
  try {
    const [page, want] = [new URL(open), new URL(asked)];
    return page.origin === want.origin && page.href.startsWith(want.href);
  } catch {
    return false;
  }
}

/** The setting `windows`, "work, personal" → the browsers that keep a window; null when it names something else. */
export function parseWindows(text: string): BrowserId[] | null {
  const names = text.split(",").map((name) => name.trim()).filter((name) => name !== "");
  const parsed = z.array(browserIdSchema).safeParse(names);
  return parsed.success ? parsed.data : null;
}

/** What a typed address means: a full one, a bare host, or nothing usable. */
export function addressOf(text: string): string | null {
  const trimmed = text.trim();
  const full = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(full);
    return url.hostname.includes(".") || url.hostname === "localhost" ? url.href : null;
  } catch {
    return null;
  }
}
