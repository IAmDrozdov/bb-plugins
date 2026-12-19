// Host-side file access: which output files may be read, and bounded reads of their tail.
import { constants } from "node:fs";
import { lstat, open, readdir, realpath, type FileHandle } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import type { AgentChunk, AgentCursor, CommandChunk, Step } from "./shared";
import { readPrompt, stepsOf } from "./transcript";

/** Where Claude Code keeps task output (`<tmp>/claude-<uid>/…/tasks`) and transcripts (`<config>/projects`). */
export interface Roots {
  tasks: string[];
  projects: string;
}

export async function claudeRoots(env: NodeJS.ProcessEnv = process.env): Promise<Roots> {
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const temps = ["/tmp", tmpdir(), env.CLAUDE_CODE_TMPDIR].filter((path): path is string => typeof path === "string" && path !== "");
  const real = await Promise.all(temps.map((path) => realpath(path).catch(() => null)));
  const tasks = [...new Set(real.filter((path): path is string => path !== null))].map((root) => join(root, uid === null ? "claude" : `claude-${uid}`));
  const config = env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const projects = await realpath(join(config, "projects")).catch(() => join(config, "projects"));
  return { tasks, projects };
}

export type Located = { status: "found"; path: string } | { status: "missing" } | { status: "refused"; reason: string };

const isInside = (path: string, root: string) => path.startsWith(root.endsWith(sep) ? root : root + sep);
const isPlainPath = (path: string) => isAbsolute(path) && !path.includes("\0") && !path.split(/[\\/]/).includes("..");

async function realFile(path: string): Promise<string | null> {
  const real = await realpath(path).catch(() => null);
  if (real === null) return null;
  return (await lstat(real).then((info) => info.isFile(), () => false)) ? real : null;
}

/** A command's output file, as bb's events name it: `<tasks root>/…/tasks/<familyId>.output`. */
export async function commandOutputFile(path: string, familyId: string, roots: Roots): Promise<Located> {
  const name = `${familyId}.output`;
  if (!isPlainPath(path) || basename(path) !== name || basename(dirname(path)) !== "tasks") {
    return { status: "refused", reason: "not a task output path" };
  }
  const real = await realFile(path);
  if (real === null) return { status: "missing" };
  if (basename(real) !== name || basename(dirname(real)) !== "tasks" || !roots.tasks.some((root) => isInside(real, root))) {
    return { status: "refused", reason: "outside Claude Code's tasks folder" };
  }
  return { status: "found", path: real };
}

const located = new Map<string, string>();

/** The transcript in any project folder under `projects`, at `<session>/subagents/<name>`; remembered once found. */
async function findTranscript(sessionId: string, name: string, roots: Roots): Promise<string | null> {
  const key = `${sessionId}/${name}`;
  const known = located.get(key);
  if (known !== undefined && (await lstat(known).then((info) => info.isFile(), () => false))) return known;
  located.delete(key);
  const folders = await readdir(roots.projects, { withFileTypes: true }).catch(() => []);
  for (const folder of folders) {
    if (!folder.isDirectory()) continue;
    const file = join(roots.projects, folder.name, sessionId, "subagents", name);
    if (await lstat(file).then((info) => info.isFile(), () => false)) {
      if (located.size > 200) located.clear();
      located.set(key, file);
      return file;
    }
  }
  return null;
}

/**
 * An agent's transcript. bb names its output file (a link to the transcript) only once the agent
 * ends; until then the file is found by the session and agent ids from bb's events.
 */
export async function agentTranscriptFile(
  args: { path: string | null; sessionId: string; familyId: string },
  roots: Roots,
): Promise<Located> {
  const name = `agent-${args.familyId}.jsonl`;
  let real: string | null = null;
  if (args.path !== null) {
    if (!isPlainPath(args.path) || basename(args.path) !== `${args.familyId}.output` || basename(dirname(args.path)) !== "tasks") {
      return { status: "refused", reason: "not a task output path" };
    }
    real = await realFile(args.path);
  }
  if (real === null) {
    // bb names the file only when the agent ends, and the tasks folder can be cleaned before the transcript is.
    const candidate = await findTranscript(args.sessionId, name, roots);
    real = candidate === null ? null : await realFile(candidate);
    if (real === null) return { status: "missing" };
  }
  const subagents = dirname(real);
  if (basename(real) !== name || basename(subagents) !== "subagents" || basename(dirname(subagents)) !== args.sessionId || !isInside(real, roots.projects)) {
    return { status: "refused", reason: "outside Claude Code's projects folder" };
  }
  return { status: "found", path: real };
}

export const LIMITS = {
  commandInitial: 64 * 1024,
  commandMax: 256 * 1024,
  agentInitial: 1024 * 1024,
  agentMax: 4 * 1024 * 1024,
  promptMax: 256 * 1024,
  steps: 3000,
};

export async function readRange(handle: FileHandle, start: number, end: number): Promise<Buffer> {
  const length = Math.max(0, end - start);
  const buffer = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const { bytesRead } = await handle.read(buffer, read, length - read, start + read);
    if (bytesRead === 0) break;
    read += bytesRead;
  }
  return buffer.subarray(0, read);
}

/** Bytes to drop at the start of a buffer cut inside a UTF-8 character. */
export function leadingContinuation(buffer: Uint8Array): number {
  let index = 0;
  while (index < buffer.length && index < 3 && (buffer[index]! & 0xc0) === 0x80) index++;
  return index;
}

/** Length of the buffer up to the last complete UTF-8 character. */
export function completeLength(buffer: Uint8Array): number {
  const length = buffer.length;
  for (let back = 1; back <= Math.min(4, length); back++) {
    const byte = buffer[length - back]!;
    if ((byte & 0xc0) === 0x80) continue;
    const need = byte < 0x80 ? 1 : byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return back < need ? length - back : length;
  }
  return length;
}

/** The new part of a command's output after `cursor`, or its tail when `cursor` is null. */
export async function readCommandChunk(file: string, cursor: number | null): Promise<CommandChunk> {
  const handle = await openChecked(file);
  try {
    const { size } = await handle.stat();
    const reset = cursor === null || cursor > size;
    const from = reset ? Math.max(0, size - LIMITS.commandInitial) : Math.max(cursor, size - LIMITS.commandMax);
    const skippedBytes = reset ? from : from - cursor;
    const buffer = await readRange(handle, from, size);
    const head = from > 0 && (reset || skippedBytes > 0) ? leadingContinuation(buffer) : 0;
    const end = Math.max(head, completeLength(buffer));
    return { found: true, text: buffer.subarray(head, end).toString("utf8"), cursor: from + end, reset, skippedBytes };
  } finally {
    await handle.close();
  }
}

/** Opens a file that was checked a moment ago, refusing one swapped since for a link, a pipe or a device. */
export async function openChecked(file: string): Promise<FileHandle> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  if ((await handle.stat()).isFile()) return handle;
  await handle.close();
  throw new Error("not a regular file");
}

async function promptOf(handle: FileHandle): Promise<string | null> {
  const head = await readRange(handle, 0, LIMITS.promptMax);
  const end = head.lastIndexOf(10);
  if (end === -1) return null;
  // Attachment records may come before the first user message.
  for (const line of head.subarray(0, end).toString("utf8").split("\n").slice(0, PROMPT_LINES)) {
    const prompt = readPrompt(line);
    if (prompt !== null) return prompt;
  }
  return null;
}

const PROMPT_LINES = 40;

/** Readable steps written to an agent's transcript after `cursor`, or from its tail when `cursor` is null. */
export async function readAgentChunk(file: string, cursor: AgentCursor | null): Promise<AgentChunk> {
  const handle = await openChecked(file);
  try {
    const { size } = await handle.stat();
    const reset = cursor === null || cursor.offset > size;
    let from: number;
    let skipPartial: boolean;
    if (reset) {
      from = Math.max(0, size - LIMITS.agentInitial);
      skipPartial = from > 0;
    } else if (size - cursor.offset > LIMITS.agentMax) {
      from = size - LIMITS.agentMax;
      skipPartial = true;
    } else {
      from = cursor.offset;
      skipPartial = cursor.skipPartial;
    }
    const skippedBytes = reset ? from : from - cursor.offset;
    const buffer = await readRange(handle, from, Math.min(size, from + LIMITS.agentMax));
    const prompt = reset ? await promptOf(handle) : null;
    const chunk = (steps: Step[], offset: number, partial: boolean): AgentChunk => ({
      found: true,
      prompt,
      steps,
      cursor: { offset, skipPartial: partial },
      reset,
      skippedBytes,
    });
    let start = 0;
    if (skipPartial) {
      const newline = buffer.indexOf(10);
      if (newline === -1) return chunk([], from + buffer.length, true);
      start = newline + 1;
    }
    const last = buffer.lastIndexOf(10);
    if (last < start) {
      // No complete line yet; a line longer than one read is skipped rather than held.
      const tooLong = buffer.length - start >= LIMITS.agentMax;
      return tooLong ? chunk([], from + buffer.length, true) : chunk([], from + start, false);
    }
    const lines = buffer.subarray(start, last).toString("utf8").split("\n");
    const steps = lines.flatMap(stepsOf);
    return chunk(steps.length > LIMITS.steps ? steps.slice(-LIMITS.steps) : steps, from + last + 1, false);
  } finally {
    await handle.close();
  }
}
