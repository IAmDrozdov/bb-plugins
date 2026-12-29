// The other levers of the game mode, as text in and text out: what `ps`, `docker` and macOS say, without calling them.
import type { App, Container } from "./host-contract";

export interface ProcessRow {
  pid: number;
  startedAt: string;
  comm: string;
}

/** Rows of `ps -o pid=,lstart=,comm=` in the C locale. */
export function parseProcesses(text: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(\S.*)$/.exec(line);
    if (match !== null) rows.push({ pid: Number(match[1]), startedAt: match[2]!.replace(/\s+/g, " "), comm: match[3]!.trimEnd() });
  }
  return rows;
}

/** What Steam installs beside games. */
const NOT_A_GAME = /^(?:Steamworks Shared|Steam Controller Configs|SteamLinuxRuntime.*|Proton.*)$/i;
export interface FoundGame {
  row: ProcessRow;
  pids: number[];
  /** Steam's folder and the game's own folder in it; null for a game from elsewhere. */
  steam: { root: string; folder: string } | null;
}

/** The first process that runs from a folder of games, with everything that runs from the same place. */
export function findGame(rows: ProcessRow[], folders: string[]): FoundGame | null {
  for (const row of [...rows].sort((a, b) => a.pid - b.pid)) {
    const steam = /^(.*\/steamapps)\/common\/([^/]+)\//.exec(row.comm);
    if (!folders.some((folder) => row.comm.includes(folder)) || (steam !== null && NOT_A_GAME.test(steam[2]!))) continue;
    const place = steam?.[0] ?? /^(.*?\.app)\//.exec(row.comm)?.[0] ?? row.comm;
    return { row, pids: rows.filter((each) => each.comm.startsWith(place)).map((each) => each.pid), steam: steam === null ? null : { root: steam[1]!, folder: steam[2]! } };
  }
  return null;
}

/** The name in Steam's `appmanifest_*.acf` when it is the manifest of this folder. */
export function manifestName(text: string, folder: string): string | null {
  const value = (key: string) => new RegExp(`^\\s*"${key}"\\s+"([^"\\n]{1,100})"`, "m").exec(text)?.[1] ?? null;
  return value("installdir")?.toLowerCase() === folder.toLowerCase() ? value("name") : null;
}

/** A game without a manifest is called after its app or its folder. */
export const plainGameName = ({ row, steam }: FoundGame): string => (steam?.folder ?? /\/([^/]+)\.app\//.exec(row.comm)?.[1] ?? row.comm.slice(row.comm.lastIndexOf("/") + 1)).slice(0, 100);

export const DOCKER_APP = "com.docker.docker";
/** Never offered and never closed: the system's own, the game's shop, and terminals with whatever runs in them. */
const KEPT = new Set([
  "com.apple.finder",
  "dev.bb.desktop",
  "com.valvesoftware.steam",
  "com.apple.Terminal",
  "com.googlecode.iterm2",
  "com.mitchellh.ghostty",
  "dev.warp.Warp-Stable",
  "net.kovidgoyal.kitty",
  "org.alacritty",
  "com.github.wez.wezterm",
]);

/** Prints `[id, name, bundle path, activation policy]` of what runs; needs no permission. */
export const LIST_APPS = `ObjC.import("AppKit");
const all = $.NSWorkspace.sharedWorkspace.runningApplications;
const found = [];
for (let at = 0; at < Number(all.count); at++) {
  const app = all.objectAtIndex(at);
  if (app.bundleURL.isNil() || app.bundleIdentifier.isNil()) continue;
  found.push([ObjC.unwrap(app.bundleIdentifier), ObjC.unwrap(app.localizedName), ObjC.unwrap(app.bundleURL.path), Number(app.activationPolicy)]);
}
JSON.stringify(found);`;
/** Asks one app to quit, as its own menu does: it may ask about unsaved work and stay. */
export const QUIT_APP = `ObjC.import("AppKit");
function run([id]) {
  const all = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id);
  for (let at = 0; at < Number(all.count); at++) all.objectAtIndex(at).terminate;
}`;

/** Apps with a window or a Dock icon that may be closed, the game and bb left out. */
export function closableApps(text: string, rows: ProcessRow[], out: { bb: string | null; folders: string[] }): App[] {
  let listed: unknown;
  try {
    listed = JSON.parse(text);
  } catch {
    return [];
  }
  const apps = new Map<string, App>();
  for (const each of Array.isArray(listed) ? listed : []) {
    const [id, name, path, policy] = each as unknown[];
    if (typeof id !== "string" || typeof name !== "string" || typeof path !== "string" || !/^[\w.-]{1,155}$/.test(id)) continue;
    // Docker lives in the menu bar, so it does not count as a regular app.
    if ((policy !== 0 && id !== DOCKER_APP) || KEPT.has(id) || apps.has(id)) continue;
    if (path === out.bb || out.folders.some((folder) => `${path}/`.includes(folder))) continue;
    const pids = rows.filter((row) => row.comm.startsWith(`${path}/`)).map((row) => row.pid);
    if (pids.length > 0) apps.set(id, { id, name: name.slice(0, 200), pids });
  }
  return [...apps.values()];
}

export const PS_FORMAT = '{{.ID}}\t{{.Names}}\t{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.project.working_dir"}}';
export const STATS_FORMAT = "{{.ID}}\t{{.CPUPerc}}\t{{.MemUsage}}";
const UNITS: Record<string, number> = { B: 1, KIB: 1024, MIB: 1024 ** 2, GIB: 1024 ** 3, TIB: 1024 ** 4 };

/** `docker stats` in STATS_FORMAT, by container id. */
export function parseStats(text: string): Map<string, { cpu: number; mem: number }> {
  const found = new Map<string, { cpu: number; mem: number }>();
  for (const line of text.split("\n")) {
    const match = /^([0-9a-f]{12,64})\t([\d.]+)%\t([\d.]+)([KMGT]?i?B)\b/i.exec(line);
    if (match !== null) found.set(match[1]!, { cpu: Number(match[2]), mem: Math.round(Number(match[3]) * (UNITS[match[4]!.toUpperCase()] ?? 1)) });
  }
  return found;
}
/** `docker ps` in PS_FORMAT. */
export function parseContainers(text: string, stats: ReadonlyMap<string, { cpu: number; mem: number }>): Container[] {
  return text.split("\n").flatMap((line) => {
    const [id = "", name = "", project = "", folder = ""] = line.split("\t");
    if (!/^[0-9a-f]{12,64}$/.test(id) || name === "") return [];
    return [{ id, name: name.slice(0, 200), project: project.slice(0, 200) || null, folder: folder.slice(0, 4096) || null, ...(stats.get(id) ?? { cpu: 0, mem: 0 }) }];
  });
}
