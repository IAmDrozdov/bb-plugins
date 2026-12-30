// Which browser a link from a chat belongs to. Pure, so the page and the server can both read it.
import type { BrowserId } from "./browsers";

export type LinkLists = Record<BrowserId, readonly string[]>;

const plain = (address: string) => address.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();

/** `github.com/acme` covers that path and what is under it; `acme.com` covers its subdomains too. */
function covers(address: string, url: URL): boolean {
  const [host = "", ...rest] = address.split("/");
  const path = rest.length === 0 ? "" : `/${rest.join("/")}`;
  const page = url.pathname.toLowerCase();
  return (url.hostname === host || url.hostname.endsWith(`.${host}`)) && (path === "" || page === path || page.startsWith(`${path}/`));
}

/** The browser with the longest address that covers the link; null when none does. */
export function ownerOf(link: string, lists: LinkLists): BrowserId | null {
  const url = new URL(link);
  let best: { id: BrowserId; length: number } | null = null;
  for (const id of ["work", "personal"] as const)
    for (const address of lists[id].map(plain)) if (covers(address, url) && address.length > (best?.length ?? 0)) best = { id, length: address.length };
  return best?.id ?? null;
}

/** `~/work, ~/code/app` → absolute folders. */
export const foldersOf = (text: string, home: string): string[] =>
  text
    .split(/[,\n]/)
    .map((part) => part.trim().replace(/\/+$/, ""))
    .filter((part) => part !== "")
    .map((part) => (part === "~" ? home : part.startsWith("~/") ? `${home}/${part.slice(2)}` : part));
export const isInside = (path: string, folders: readonly string[]): boolean => folders.some((folder) => path === folder || path.startsWith(`${folder}/`));

/** A site of the internet, not bb itself nor a server on this computer or network: those need no sign-in and stay in bb's browser. */
export function isSite(link: string, here: string): boolean {
  if (!URL.canParse(link)) return false;
  const { protocol, hostname, origin } = new URL(link);
  if (!/^https?:$/.test(protocol) || origin === here || !hostname.includes(".") || hostname.startsWith("[")) return false;
  return !/^(127|10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\.|\.(local|localhost)$|(^|\.)getbb\.app$/.test(hostname);
}
