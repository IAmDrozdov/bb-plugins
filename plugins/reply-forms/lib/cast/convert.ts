// A copy of a video that every Cast device plays: H.264 up to 1080p with AAC sound. Needs ffmpeg on this machine.
import { spawn } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { MediaFile } from "../media.ts";

const LIMIT = 15 * 60_000;
/** An app started from the Dock has a short PATH without these. */
const FOLDERS = ["/opt/homebrew/bin", "/usr/local/bin"];

export type Converted = { file: MediaFile; remove: () => Promise<void> };

export async function convertForTv(file: MediaFile, signal: AbortSignal): Promise<Converted> {
  const folder = await mkdtemp(path.join(os.tmpdir(), "bb-cast-"));
  const remove = () => rm(folder, { recursive: true, force: true });
  const target = path.join(folder, "video.mp4");
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        "ffmpeg",
        [
          "-nostdin", "-v", "error", "-i", file.path, "-map", "0:v:0", "-map", "0:a:0?",
          "-vf", "scale=min(1920\\,iw):min(1080\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2:out_range=tv,format=yuv420p",
          "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-profile:v", "high", "-level", "4.1",
          "-c:a", "aac", "-ac", "2", "-movflags", "+faststart", target,
        ],
        {
          stdio: "ignore",
          signal: AbortSignal.any([signal, AbortSignal.timeout(LIMIT)]),
          env: { ...process.env, PATH: [process.env.PATH, ...FOLDERS].filter(Boolean).join(path.delimiter) },
        },
      );
      child.once("error", reject);
      child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ended with code ${code}.`))));
    });
    const { size } = await stat(target);
    return { file: { path: target, name: file.name, type: "video/mp4", size }, remove };
  } catch (error) {
    await remove();
    throw error;
  }
}
