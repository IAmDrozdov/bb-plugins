import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export function voiceFor(script: string): string {
  const cyrillic = script.match(/\p{Script=Cyrillic}/gu)?.length ?? 0;
  const latin = script.match(/\p{Script=Latin}/gu)?.length ?? 0;
  return cyrillic > latin ? "Milena" : "Samantha";
}

export async function synthesize(script: string, signal?: AbortSignal): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), "bb-report-audio-"));
  try {
    const source = join(directory, "script.txt");
    const aiff = join(directory, "speech.aiff");
    const m4a = join(directory, "speech.m4a");
    await writeFile(source, script, { mode: 0o600 });
    await exec("/usr/bin/say", ["-v", voiceFor(script), "-r", "165", "-f", source, "-o", aiff], {
      signal,
      timeout: 120_000,
    });
    await exec("/usr/bin/afconvert", ["-f", "m4af", "-d", "aac", aiff, m4a], {
      signal,
      timeout: 30_000,
    });
    return await readFile(m4a);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
