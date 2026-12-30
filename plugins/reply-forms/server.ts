// bb-plugin-reply-forms backend: saved form answers and confined reads of local HTML reports.
import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { convertForTv } from "./lib/cast/convert.ts";
import { findTargets } from "./lib/cast/find.ts";
import { createCasting } from "./lib/cast/session.ts";
import { shareFile } from "./lib/cast/share.ts";
import { createTv, openTls } from "./lib/cast/tv.ts";
import { createFileFinder, type ThreadPlace } from "./lib/find-files.ts";
import { withMediaScript, withoutWorkers } from "./lib/media-frame.ts";
import { findMedia, mediaResponse } from "./lib/media.ts";
import { pagePlace } from "./lib/page-address.ts";

const MAX_REPORT_BYTES = 5 * 1024 * 1024;
/** The browser takes a page the chat does not. */
const MAX_PAGE_BYTES = 300 * 1024 * 1024;
const MAX_STATE_CHARS = 200_000; // kv values are capped at 256KB
const DEFAULT_ROOTS = "~/work-reports";

const stateKey = z
  .string()
  .min(1)
  .max(300)
  .regex(/^[\w.:#-]+$/, "unexpected characters in the form key");

const reportError = z.enum(["bad-path", "not-html", "not-found", "not-allowed", "too-large"]);
export type ReportErrorCode = z.infer<typeof reportError>;

const reportFile = z.string().trim().min(1).max(2000);
const seconds = z.number().min(0).max(1_000_000);
const fileTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("workspace"), environmentId: z.string(), path: z.string() }),
  z.object({ kind: z.literal("thread-storage"), threadId: z.string(), path: z.string() }),
  z.object({ kind: z.literal("host"), hostId: z.string(), path: z.string() }),
]);
const castState = z.object({
  /** The page with the video: a report's path, or the address bb serves the page at. */
  report: z.string(),
  src: z.string(),
  device: z.string(),
  phase: z.enum(["connecting", "converting", "playing", "paused", "buffering", "failed"]),
  error: z.enum(["no-file", "no-device", "unreachable", "unplayable", "blocked", "lost"]).nullable(),
  time: z.number(),
  duration: z.number().nullable(),
});

export const rpcContract = defineRpcContract({
  form_state_get: {
    input: z.object({ key: stateKey }),
    output: z.object({ state: z.string().nullable() }),
  },
  form_state_set: {
    input: z.object({ key: stateKey, state: z.string().max(MAX_STATE_CHARS) }),
    output: z.object({ saved: z.literal(true) }),
  },
  report_read: {
    input: z.object({ file: reportFile }),
    output: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("html"),
        path: z.string(),
        name: z.string(),
        content: z.string(),
        sha256: z.string(),
      }),
      z.object({
        kind: z.literal("error"),
        code: reportError,
        message: z.string(),
        roots: z.array(z.string()),
      }),
    ]),
  },
  files_find: {
    input: z.object({ threadId: z.string().min(1).max(100), names: z.array(z.string().min(1).max(400)).max(60) }),
    output: z.object({ files: z.array(fileTarget.nullable()) }),
  },
  cast_devices: {
    input: z.object({}),
    output: z.object({ devices: z.array(z.object({ id: z.string(), name: z.string(), model: z.string() })) }),
  },
  cast_state: {
    input: z.object({}),
    output: z.object({ state: castState.nullable() }),
  },
  cast_start: {
    input: z.object({ report: reportFile, src: z.string().min(1).max(2000), device: z.string().min(1).max(300), time: seconds }),
    output: z.object({ state: castState.nullable() }),
  },
  cast_control: {
    input: z.discriminatedUnion("action", [
      z.object({ action: z.enum(["play", "pause", "stop"]) }),
      z.object({ action: z.literal("seek"), time: seconds }),
    ]),
    output: z.object({ state: castState.nullable() }),
  },
});

/** The realtime channel with the state of the TV, `null` when nothing plays there. */
export const CAST_CHANGED = "cast";

function expandHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2));
  return value;
}

/** The allowed report folders from the setting: one per line or comma, absolute or `~/`. */
export function parseRoots(setting: string): string[] {
  return setting
    .split(/[\n,]/)
    .map((entry) => expandHome(entry.trim()))
    .filter((entry) => entry !== "" && path.isAbsolute(entry))
    .map((entry) => path.normalize(entry));
}

const isHtml = (file: string) => /\.html?$/i.test(file);

type ReportResult =
  | { kind: "html"; path: string; name: string; content: string; sha256: string }
  | { kind: "error"; code: ReportErrorCode; message: string; roots: string[] };

type ReportPlace = { kind: "place"; path: string; size: number } | Extract<ReportResult, { kind: "error" }>;

/** Find an HTML file only if its real path lies inside one of the allowed folders. */
export async function findReport(file: string, roots: string[]): Promise<ReportPlace> {
  const fail = (code: ReportErrorCode, message: string): ReportPlace => ({ kind: "error", code, message, roots });
  let requested = file.trim();
  if (requested.startsWith("file://")) {
    try {
      requested = fileURLToPath(requested);
    } catch {
      return fail("bad-path", "The file URL is not valid.");
    }
  }
  requested = expandHome(requested);
  if (!path.isAbsolute(requested)) return fail("bad-path", "The report path must be absolute or start with ~/.");
  if (!isHtml(requested)) return fail("not-html", "Only .html and .htm files are shown.");

  let real: string;
  try {
    real = await realpath(requested);
  } catch {
    return fail("not-found", "The report file does not exist.");
  }
  if (!isHtml(real)) return fail("not-html", "Only .html and .htm files are shown.");

  let allowed = false;
  for (const root of roots) {
    let realRoot: string;
    try {
      realRoot = await realpath(root);
    } catch {
      continue; // a folder that does not exist allows nothing
    }
    if (real.startsWith(realRoot + path.sep)) {
      allowed = true;
      break;
    }
  }
  if (!allowed) return fail("not-allowed", "The file is outside the folders this plugin may show.");

  const info = await stat(real);
  if (!info.isFile()) return fail("not-found", "The report path is not a file.");
  return { kind: "place", path: real, size: info.size };
}

export async function readReport(file: string, roots: string[], limit = MAX_REPORT_BYTES): Promise<ReportResult> {
  const place = await findReport(file, roots);
  if (place.kind === "error") return place;
  if (place.size > limit) {
    return { kind: "error", code: "too-large", message: `The report is ${place.size} bytes; the limit is ${limit}.`, roots };
  }
  const content = await readFile(place.path, "utf8");
  return {
    kind: "html",
    path: place.path,
    name: path.basename(place.path),
    content,
    sha256: createHash("sha256").update(content, "utf8").digest("hex"),
  };
}

// The page keeps an origin of its own, so its scripts cannot call bb. Links and downloads work, unlike in the frame.
const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy":
    "sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

const REFUSED: Partial<Record<ReportErrorCode, number>> = { "not-found": 404, "too-large": 413 };

/** The report as a page of its own, for the browser. */
export function reportPage(result: ReportResult): Response {
  if (result.kind === "html") {
    const page = withoutWorkers(withMediaScript(result.content, { report: result.path, cast: null }));
    return new Response(page, { headers: PAGE_HEADERS });
  }
  return new Response(result.message, {
    status: REFUSED[result.code] ?? 403,
    headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" },
  });
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    reportRoots: {
      type: "string",
      label: "Report folders",
      description:
        "Folders whose HTML files the ::report directive may show, one per line. Absolute paths or ~/ paths on the machine that runs the bb server.",
      experimental_multiline: true,
      default: DEFAULT_ROOTS,
    },
  });

  const roots = async () => parseRoots((await settings.get()).reportRoots);
  async function findFile(report: string, src: string) {
    const place = await findReport(report, await roots());
    return place.kind === "place" ? findMedia(place.path, src) : null;
  }

  /** The machine this server runs on: only its files are read directly. */
  const ownHost = async () => (await bb.sdk.system.config()).primaryHostId;
  async function environmentOf(threadId: string) {
    const thread = await bb.sdk.threads.get({ threadId, include: "environment" });
    return ("environment" in thread ? thread.environment : null) ?? null;
  }
  /** The page or video bb shows by itself, when it lies on this machine. */
  async function findPage(address: string): Promise<string | null> {
    const place = pagePlace(address);
    if (place === null) return null;
    let folder: { hostId: string | null; root: string | null };
    if (place.kind === "workspace") {
      const environment = await bb.sdk.environments.get({ environmentId: place.environmentId });
      folder = { hostId: environment.hostId, root: environment.path };
    } else if (place.kind === "thread-storage") {
      const storage = await bb.sdk.threads.storageLocation({ threadId: place.threadId });
      folder = { hostId: storage.hostId, root: storage.storageRootPath };
    } else {
      folder = { hostId: (await environmentOf(place.threadId))?.hostId ?? null, root: "/" };
    }
    if (folder.root === null || folder.hostId === null || folder.hostId !== (await ownHost())) return null;
    return path.join(folder.root, place.path);
  }
  // The TV may also get a video from a page of bb's own. `/media` may not: any framed page can ask it.
  async function findForTv(page: string, src: string) {
    if (pagePlace(page) === null) return findFile(page, src);
    const file = await findPage(page).catch(() => null);
    return file === null ? null : findMedia(file, src);
  }

  async function placeOf(threadId: string): Promise<ThreadPlace> {
    const [environment, storage, own] = await Promise.all([environmentOf(threadId), bb.sdk.threads.storageLocation({ threadId }), ownHost()]);
    const files = { includeFiles: true, includeDirectories: false, limit: 50 };
    const folders: ThreadPlace["folders"] = [];
    if (environment !== null) {
      const environmentId = environment.id;
      folders.push({
        root: environment.hostId === own ? environment.path : null,
        // A file of an extra folder comes with that folder, and gets its whole path.
        search: async (query) =>
          (await bb.sdk.environments.paths({ environmentId, query, ...files })).paths.map((each) => (each.folderPath === null ? each.path : path.join(each.folderPath, each.path))),
        target: (file) => (path.isAbsolute(file) ? { kind: "host", hostId: environment.hostId, path: file } : { kind: "workspace", environmentId, path: file }),
      });
    }
    folders.push({
      root: storage.hostId === own ? storage.storageRootPath : null,
      search: async (query) => (await bb.sdk.threads.storagePaths({ threadId, query, ...files })).paths.map((each) => each.path),
      target: (file) => ({ kind: "thread-storage", threadId, path: file }),
    });
    return { folders, hostId: environment === null || environment.hostId === own ? own : null };
  }
  const findFiles = createFileFinder({ placeOf, reportRoots: roots, expandHome });

  const casting = createCasting({
    findFile: findForTv,
    findTargets,
    connect: async ({ host, port }, on) => createTv(await openTls(host, port), on),
    share: shareFile,
    convert: convertForTv,
    changed: (state) => bb.realtime.publish(CAST_CHANGED, state),
    warn: (message) => bb.log.warn(message),
  });
  bb.onDispose(() => casting.dispose());

  bb.http.route("GET", "/report", async (context) => reportPage(await readReport(context.req.query("file") ?? "", await roots(), MAX_PAGE_BYTES)));
  bb.http.route("GET", "/media", async (context) =>
    mediaResponse(await findFile(context.req.query("file") ?? "", context.req.query("src") ?? ""), context.req.header("range")));

  bb.rpc.register(rpcContract, {
    form_state_get: async ({ key }) => ({ state: (await bb.storage.kv.get<string>(`form:${key}`)) ?? null }),
    form_state_set: async ({ key, state }) => {
      await bb.storage.kv.set(`form:${key}`, state);
      return { saved: true as const };
    },
    report_read: async ({ file }) => readReport(file, await roots()),
    files_find: async ({ threadId, names }) => ({ files: await findFiles(threadId, names) }),
    cast_devices: async () => ({ devices: (await casting.devices()).map(({ id, name, model }) => ({ id, name, model })) }),
    cast_state: () => ({ state: casting.current() }),
    cast_start: async (request) => ({ state: await casting.start(request) }),
    cast_control: (command) => ({ state: casting.control(command) }),
  });
}
