// Where a file named in a message lies: the thread's folder, its storage, then the report folders.
import { opendir, stat } from "node:fs/promises";
import path from "node:path";
import { hasExtension } from "./file-names.ts";

export type FileTarget =
  | { kind: "workspace"; environmentId: string; path: string }
  | { kind: "thread-storage"; threadId: string; path: string }
  | { kind: "host"; hostId: string; path: string };

/** A folder of the thread. `root` is null on another machine, where only the search works. The search may answer with whole paths. */
type Folder = { root: string | null; search: (name: string) => Promise<string[]>; target: (file: string) => FileTarget };
export type ThreadPlace = { folders: Folder[]; hostId: string | null };

type Parts = {
  placeOf: (threadId: string) => Promise<ThreadPlace>;
  reportRoots: () => Promise<string[]>;
  expandHome: (file: string) => string;
};

/** Shorter than the first wait of file-links.ts, so asking again finds a report written since. */
const KEEP_MS = 3_000;
const MOST_REPORT_FILES = 20_000;
/** bb answers its own plugins over HTTP, so few questions go at once. */
const AT_ONCE = 6;

const isFile = (file: string) => stat(file).then((info) => info.isFile(), () => false);

/** Every file under the folders, up to a limit. */
async function listFiles(roots: string[]): Promise<string[]> {
  const files: string[] = [];
  for (const root of roots) {
    try {
      for await (const entry of await opendir(root, { recursive: true })) {
        if (entry.isFile()) files.push(path.join(entry.parentPath, entry.name));
        if (files.length >= MOST_REPORT_FILES) return files;
      }
    } catch {
      // A folder that does not exist holds nothing.
    }
  }
  return files;
}

/** The only path that ends with this name. Two of them would be a guess. */
function only(paths: readonly string[], name: string): string | null | "several" {
  const found = [...new Set(paths.filter((each) => each === name || each.endsWith(`/${name}`)))];
  return found.length > 1 ? "several" : (found[0] ?? null);
}

export function createFileFinder({ placeOf, reportRoots, expandHome }: Parts) {
  let reports: { key: string; at: number; files: Promise<string[]> } | null = null;

  async function reportFiles(): Promise<string[]> {
    const roots = await reportRoots();
    const key = roots.join("\n");
    if (reports === null || reports.key !== key || Date.now() - reports.at > KEEP_MS) {
      const mine = { key, at: Date.now(), files: listFiles(roots) };
      reports = mine;
      // Freshness counts from the end of the read.
      void mine.files.then(() => (mine.at = Date.now()));
    }
    return reports.files;
  }

  async function find(given: string, { folders, hostId }: ThreadPlace): Promise<FileTarget | null> {
    const whole = expandHome(given);
    if (path.isAbsolute(whole)) return hostId !== null && (await isFile(whole)) ? { kind: "host", hostId, path: whole } : null;
    const name = path.posix.normalize(given);
    for (const { root, target } of folders) {
      if (root !== null && (await isFile(path.join(root, name)))) return target(name);
    }
    if (!hasExtension(name)) return null;
    for (const { search, target } of folders) {
      const found = only(await search(name), name);
      if (found === "several") return null;
      if (found !== null) return target(found);
    }
    const report = hostId === null ? null : only(await reportFiles(), name);
    return report === null || report === "several" ? null : { kind: "host", hostId: hostId!, path: report };
  }

  /** One answer for each name, in their order. */
  return async function findFiles(threadId: string, names: readonly string[]): Promise<Array<FileTarget | null>> {
    const place = await placeOf(threadId);
    const answers: Array<FileTarget | null> = names.map(() => null);
    let next = 0;
    const work = async () => {
      for (let at = next++; at < names.length; at = next++) answers[at] = await find(names[at]!, place).catch(() => null);
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, names.length) }, work));
    return answers;
  };
}
