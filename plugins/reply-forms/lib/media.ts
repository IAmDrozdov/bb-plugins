// Videos and posters that lie beside a report: which file may be read, and the answer to a range request.
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

const TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

export type MediaFile = { path: string; name: string; type: string; size: number };

/** The file a report names by a relative address, only from the report's own folder and the folders in it. */
export async function findMedia(report: string, src: string): Promise<MediaFile | null> {
  let relative = src.trim().replace(/[?#].*$/s, "");
  try {
    relative = decodeURIComponent(relative);
  } catch {
    return null;
  }
  if (relative === "" || relative.includes("\0") || path.isAbsolute(relative) || /^[a-z][a-z\d+.-]*:/i.test(relative)) return null;
  try {
    const folder = await realpath(path.dirname(report));
    const real = await realpath(path.resolve(folder, relative));
    const type = TYPES[path.extname(real).toLowerCase()];
    if (type === undefined || !real.startsWith(folder + path.sep)) return null;
    const info = await stat(real);
    if (!info.isFile() || info.size === 0) return null;
    return { path: real, name: path.basename(real), type, size: info.size };
  } catch {
    return null;
  }
}

export type MediaPart = { status: 200 | 206 | 416; headers: Record<string, string>; start: number; end: number };

/** What to answer to a `Range` header. Several ranges at once get the whole file, which the standard allows. */
export function mediaPart(file: MediaFile, range: string | null | undefined): MediaPart {
  const headers: Record<string, string> = {
    "content-type": file.type,
    "accept-ranges": "bytes",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  const last = file.size - 1;
  const asked = /^bytes=(\d*)-(\d*)$/.exec(range?.trim() ?? "");
  if (asked === null || (asked[1] === "" && asked[2] === "")) {
    return { status: 200, headers: { ...headers, "content-length": String(file.size) }, start: 0, end: last };
  }
  const tail = asked[1] === "";
  const start = tail ? Math.max(0, file.size - Number(asked[2])) : Number(asked[1]);
  const end = tail || asked[2] === "" ? last : Math.min(last, Number(asked[2]));
  if (start > end) return { status: 416, headers: { ...headers, "content-range": `bytes */${file.size}` }, start: 0, end: -1 };
  return {
    status: 206,
    headers: { ...headers, "content-length": String(end - start + 1), "content-range": `bytes ${start}-${end}/${file.size}` },
    start,
    end,
  };
}

/** The file, or the part asked for, as a streamed answer. */
export function mediaResponse(file: MediaFile | null, range: string | null | undefined): Response {
  if (file === null) return new Response("No such file beside the report.", { status: 404 });
  const { status, headers, start, end } = mediaPart(file, range);
  if (status === 416) return new Response(null, { status, headers });
  const stream = Readable.toWeb(createReadStream(file.path, { start, end }));
  return new Response(stream as unknown as ReadableStream, { status, headers });
}
