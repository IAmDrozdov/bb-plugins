// bb-plugin-reply-forms backend: saved form answers and confined reads of local HTML reports.
import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const MAX_REPORT_BYTES = 5 * 1024 * 1024;
const MAX_STATE_CHARS = 200_000; // kv values are capped at 256KB
const DEFAULT_ROOTS = "~/work-reports";

const stateKey = z
  .string()
  .min(1)
  .max(300)
  .regex(/^[\w.:#-]+$/, "unexpected characters in the form key");

const reportError = z.enum(["bad-path", "not-html", "not-found", "not-allowed", "too-large"]);
export type ReportErrorCode = z.infer<typeof reportError>;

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
    input: z.object({ file: z.string().trim().min(1).max(2000) }),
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
});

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

/** Read an HTML file only if its real path lies inside one of the allowed folders. */
export async function readReport(file: string, roots: string[]): Promise<ReportResult> {
  const fail = (code: ReportErrorCode, message: string): ReportResult => ({ kind: "error", code, message, roots });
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
  if (info.size > MAX_REPORT_BYTES) {
    return fail("too-large", `The report is ${info.size} bytes; the limit is ${MAX_REPORT_BYTES}.`);
  }
  const content = await readFile(real, "utf8");
  return {
    kind: "html",
    path: real,
    name: path.basename(real),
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

/** The report as a page of its own, for the browser. */
export function reportPage(result: ReportResult): Response {
  if (result.kind === "html") return new Response(result.content, { headers: PAGE_HEADERS });
  return new Response(result.message, {
    status: result.code === "not-found" ? 404 : 403,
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

  bb.http.route("GET", "/report", async (context) => {
    const { reportRoots } = await settings.get();
    return reportPage(await readReport(context.req.query("file") ?? "", parseRoots(reportRoots)));
  });

  bb.rpc.register(rpcContract, {
    form_state_get: async ({ key }) => ({ state: (await bb.storage.kv.get<string>(`form:${key}`)) ?? null }),
    form_state_set: async ({ key, state }) => {
      await bb.storage.kv.set(`form:${key}`, state);
      return { saved: true as const };
    },
    report_read: async ({ file }) => {
      const { reportRoots } = await settings.get();
      return readReport(file, parseRoots(reportRoots));
    },
  });
}
