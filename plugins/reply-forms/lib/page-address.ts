// The addresses bb serves HTML files at: an inline preview and the side column show their pages from there.
const ADDRESS = /^\/api\/v1\/(?:environments\/([\w-]+)\/files|threads\/([\w-]+)\/(thread-storage\/files|host-files))\/([^?#]+)$/;
const MEDIA = /\.(?:mp4|m4v|mov|webm|jpe?g|png|webp)$/i;

export type PagePlace =
  | { kind: "workspace"; environmentId: string; path: string }
  | { kind: "thread-storage"; threadId: string; path: string }
  | { kind: "host"; threadId: string; path: string };

/** Which file an address means. Null for anything else, a report's own path among them. */
export function pagePlace(address: string): PagePlace | null {
  const found = ADDRESS.exec(address);
  if (found === null) return null;
  let path: string;
  try {
    path = decodeURIComponent(found[4]!);
  } catch {
    return null;
  }
  if (path.includes("\0") || path.split(/[\\/]/).includes("..")) return null;
  if (found[1] !== undefined) return { kind: "workspace", environmentId: found[1], path };
  const threadId = found[2]!;
  return found[3] === "host-files" ? { kind: "host", threadId, path: `/${path.replace(/^\/+/, "")}` } : { kind: "thread-storage", threadId, path };
}

/** The address of a video or picture a page names, only from the page's own folder and the folders in it. */
export function fileBeside(address: string, src: string): string | null {
  // Any name does for the server: only the path is taken.
  const server = "http://bb.invalid";
  let page: URL;
  let file: URL;
  try {
    page = new URL(address, server);
    file = new URL(src, page);
  } catch {
    return null;
  }
  const folder = page.pathname.slice(0, page.pathname.lastIndexOf("/") + 1);
  if (pagePlace(page.pathname) === null || file.origin !== page.origin || !file.pathname.startsWith(folder)) return null;
  const place = pagePlace(file.pathname);
  return place !== null && MEDIA.test(place.path) ? file.pathname : null;
}
