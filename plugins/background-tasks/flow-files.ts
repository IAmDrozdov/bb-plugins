// Host-side look at the files a command names: their state, and bounded reads of their text.
import { realpath, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, sep } from "node:path";
import { completeLength, openChecked, readCommandChunk, readRange } from "./files";
import type { FileFact, FileText, FileWant } from "./shared";

export const WHOLE_MAX = 256 * 1024;
const PROBE = 1024;

const SECRET_FOLDERS = new Set([".ssh", ".aws", ".gnupg", ".kube", ".azure", ".docker", ".terraform.d", "Keychains"]);
const SECRET_PATHS = /\/(\.config\/(gh|gcloud|rclone|op|hub)\/|\.git\/config$|\.bb\/[^/]*key[^/]*$)/i;
const SECRET_NAMES = /^(\.env(rc|\..*)?|.*\.env|\.dev\.vars|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.my\.cnf|\.htpasswd|\.s3cfg|\.boto|\.terraformrc|rclone\.conf|\..*_history|id_(rsa|dsa|ecdsa|ed25519).*|auth\.json|kubeconfig.*|\.(claude|mcp)\.json|\.gitconfig|\.(z|bash_?)(shrc|shenv|profile|login|rc)|\.profile|settings\.local\.json|service-account.*|.*[-_]key(\.json)?|database\.ya?ml|wrangler\.(toml|jsonc?))$/i;
const SECRET_EXTENSIONS = /\.(pem|key|p8|p12|pfx|jks|keystore|kdbx|keychain|keychain-db|gpg|asc|ovpn|tfvars|tfstate(\..*)?)$/i;
const SECRET = "secrets?|credentials?|passwords?|passwd|tokens?|cookies?|(api|secret|private|access)[_-]?keys?";
const SECRET_WORDS = new RegExp(`(^|[^a-z])(${SECRET})([^a-z]|$)`, "i");
const CODE = /\.(sh|bash|zsh|py|mjs|cjs|jsx?|tsx?|rb|pl|go|rs|java)$/i;
/** A script named after what it holds; only an environment or a number may follow: `secrets.sh`, `aws-credentials.prod.py`. */
const SECRET_SCRIPT = new RegExp(`(^|[^a-z])(${SECRET})([^a-z]+(prod|production|live|stage|staging|dev|development|local|private|sandbox|env|old|bak|backup|copy))*[^a-z]*$`, "i");
/** What is done with secrets, or another kind of token: such a script works on them and does not hold them. */
const ABOUT_SECRETS =
  /(^|[^a-z])(check|scan|find|detect|lint|audit|validate|verify|test|mask|redact|hide|rotate|renew|refresh|revoke|fetch|get|pull|read|print|show|list|sync|encrypt|decrypt|generate|gen|delete|remove|clean|clear|reset|count|parse|use|no|max|design)([^a-z]|$)/i;

/** A file whose text stays unread: keys, cookies, environment files, scripts that hold them. Code about secrets is still code. */
export function isSecret(path: string): boolean {
  const name = basename(path);
  if (path.split(sep).some((part) => SECRET_FOLDERS.has(part))) return true;
  if (SECRET_PATHS.test(path) || SECRET_NAMES.test(name) || SECRET_EXTENSIONS.test(name)) return true;
  // In a document's name a token is more often the LLM kind, in a style sheet's a design token.
  if (/\.(md|html)$/i.test(name)) return /secret|credential|password|passwd/i.test(name);
  if (/\.css$/i.test(name)) return false;
  if (!CODE.test(name)) return SECRET_WORDS.test(name);
  const stem = name.replace(CODE, "").replace(/([a-z])([A-Z])/g, "$1-$2");
  return SECRET_SCRIPT.test(stem) && !ABOUT_SECRETS.test(stem);
}

/** `$HOME/…` and `$TMPDIR/…` as this machine has them. */
export function expandPath(path: string, home = homedir(), temp = tmpdir()): string | null {
  const full = path.replace(/^\$HOME(?=\/|$)/, () => home).replace(/^\$TMPDIR(?=\/|$)/, () => temp);
  if (!isAbsolute(full) || full.includes("\0") || full.split("/").includes("..")) return null;
  return join(full);
}

const shownPath = (path: string, home = homedir()) => (path === home || path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path);

// Whether a file holds text does not change while it grows.
const binary = new Map<string, boolean>();

async function isBinary(path: string, key: string): Promise<boolean> {
  const known = binary.get(key);
  if (known !== undefined) return known;
  const handle = await openChecked(path);
  try {
    const value = (await readRange(handle, 0, PROBE)).includes(0);
    if (binary.size > 1000) binary.clear();
    binary.set(key, value);
    return value;
  } finally {
    await handle.close();
  }
}

interface Found {
  fact: FileFact;
  /** The real path, when its text may be read. */
  readable: string | null;
}

async function look(path: string): Promise<Found> {
  const full = expandPath(path);
  if (full === null) return { fact: { status: "missing", path: null, shown: path, size: 0, modifiedAt: null, ageMs: null }, readable: null };
  const base = { path: full, shown: shownPath(full) };
  const gone: Found = { fact: { ...base, status: "missing", size: 0, modifiedAt: null, ageMs: null }, readable: null };
  const real = await realpath(full).catch(() => null);
  const info = real === null ? null : await stat(real).catch(() => null);
  if (real === null || info === null) return gone;
  if (!info.isFile()) return { fact: { ...gone.fact, status: "other" }, readable: null };
  const fact = { ...base, size: info.size, modifiedAt: Math.round(info.mtimeMs), ageMs: Math.max(0, Math.round(Date.now() - info.mtimeMs)) };
  if (isSecret(full) || isSecret(real)) return { fact: { ...fact, status: "hidden" }, readable: null };
  try {
    if (info.size > 0 && (await isBinary(real, `${info.dev}:${info.ino}`))) return { fact: { ...fact, status: "binary" }, readable: null };
  } catch {
    return { fact: { ...fact, status: "other" }, readable: null };
  }
  return { fact: { ...fact, status: "text" }, readable: real };
}

/** The start of a file, unless the client already holds this version of it. */
async function readWhole(path: string, known: string | null): Promise<Omit<Extract<FileText, { mode: "whole" }>, "file" | "mode"> | null> {
  const handle = await openChecked(path);
  try {
    const { size, mtimeMs } = await handle.stat();
    const version = `${size}:${Math.round(mtimeMs)}`;
    if (version === known) return null;
    const buffer = await readRange(handle, 0, Math.min(size, WHOLE_MAX));
    return { version, text: buffer.subarray(0, completeLength(buffer)).toString("utf8"), truncated: size > WHOLE_MAX };
  } finally {
    await handle.close();
  }
}

/** The state of every path, and the texts asked for, by index into `paths`. */
export async function readFlowFiles(paths: readonly (string | null)[], wants: readonly FileWant[]): Promise<{ facts: (FileFact | null)[]; texts: FileText[] }> {
  const found = await Promise.all(paths.map((path) => (path === null ? null : look(path))));
  const texts = await Promise.all(
    wants.map(async (want): Promise<FileText | null> => {
      const path = found[want.file]?.readable ?? null;
      if (path === null) return null;
      try {
        if (want.mode === "tail") return { mode: "tail", file: want.file, chunk: await readCommandChunk(path, want.cursor) };
        const whole = await readWhole(path, want.version);
        return whole === null ? null : { mode: "whole", file: want.file, ...whole };
      } catch {
        // Gone or swapped since it was looked at; the next read says so.
        return null;
      }
    }),
  );
  return { facts: found.map((each) => each?.fact ?? null), texts: texts.filter((text): text is FileText => text !== null) };
}

