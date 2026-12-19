// `config.json`: what to check and how to fix. Each edit changes one thing and keeps every key it does not know.
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import { CHECKS, FIX_MODES, type CheckId, type FixMode } from "./model";
import { expandHome } from "./store";

type Raw = Record<string, unknown>;

export interface TargetEntry {
  id: string;
  name: string;
  path: string;
  checks: CheckId[];
  enabled: boolean;
}

export interface Config {
  stored: boolean;
  /** Null for a mode this plugin does not know. */
  fixMode: FixMode | null;
  targets: TargetEntry[];
}

/** A request that can be corrected; its message is shown as is. */
export class ConfigRefusal extends Error {}

export interface ConfigDeps {
  /** Both are null until the settings name them. */
  folder: () => Promise<string | null>;
  /** The engine's repository, the one target a fresh list starts with. */
  repo: () => Promise<string | null>;
  /** Folders that may have the `server` check. Throws when the engine cannot say. */
  serverCapable: () => Promise<string[]>;
}

const MAX_CONFIG = 1024 * 1024;
const isRaw = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);
const isCheck = (value: unknown): value is CheckId => CHECKS.includes(value as CheckId);

export const samePlace = async (a: string, b: string) => {
  const real = (path: string) => realpath(path).catch(() => resolve(path));
  return (await real(a)) === (await real(b));
};

/** `My Repo` → `my-repo`, with a number when it is taken. */
export function slug(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[^a-z0-9]+|[-.]+$/g, "")
      .slice(0, 60) || "target";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

function readTarget(raw: Raw): TargetEntry | null {
  if (typeof raw.id !== "string" || raw.id === "" || typeof raw.path !== "string") return null;
  return {
    id: raw.id,
    name: typeof raw.name === "string" && raw.name !== "" ? raw.name : raw.id,
    path: raw.path,
    checks: CHECKS.filter((check) => Array.isArray(raw.checks) && raw.checks.includes(check)),
    enabled: raw.enabled !== false,
  };
}

const EDIT_ATTEMPTS = 3;

export function createConfig(deps: ConfigDeps) {
  async function place(): Promise<string> {
    const folder = await deps.folder();
    if (folder === null) throw new ConfigRefusal("Сначала укажи в настройках плагина папку записей.");
    return folder;
  }
  const file = async () => join(await place(), "config.json");

  /** Tells one version of the file from another; null while there is none. */
  const stampOf = async () => stat(await file()).then((info) => `${info.mtimeMs}:${info.size}:${info.ino}`, () => null);

  async function readRaw(): Promise<{ raw: Raw & { targets: unknown[] }; stored: boolean; stamp: string | null }> {
    let content: string;
    const stamp = await stampOf();
    try {
      const path = await file();
      const info = await lstat(path);
      // An edit would put a plain file in place of a link.
      if (!info.isFile()) throw new ConfigRefusal("config.json не обычный файл. Плагин его не читает и поверх не пишет.");
      if (info.size > MAX_CONFIG) throw new ConfigRefusal("Файл config.json слишком большой.");
      content = await readFile(path, "utf8");
    } catch (error) {
      if (error instanceof ConfigRefusal) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return { raw: await initial(), stored: false, stamp: null };
      throw new ConfigRefusal(`Файл config.json не читается: ${code ?? String(error)}.`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(content);
    } catch {
      throw new ConfigRefusal("В config.json не JSON. Исправь или удали файл: поверх него плагин ничего не пишет.");
    }
    if (!isRaw(raw) || (raw.targets !== undefined && !Array.isArray(raw.targets)))
      throw new ConfigRefusal("config.json устроен не так, как ждёт плагин. Поверх него плагин ничего не пишет.");
    return { raw: { ...raw, targets: (raw.targets as unknown[] | undefined) ?? [] }, stored: true, stamp };
  }

  /** What the engine writes on its first start. */
  async function initial() {
    const path = await deps.repo();
    const name = path === null ? "" : basename(path);
    return { version: 1, fixMode: "ask", targets: path === null ? [] : [{ id: slug(name, new Set()), name: name || path, path, checks: [...CHECKS], enabled: true }] };
  }

  /** False when the engine changed the file since it was read. */
  async function write(raw: Raw, stamp: string | null): Promise<boolean> {
    const folder = await place();
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const temporary = join(folder, `.config.${randomUUID()}.tmp`);
    try {
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(raw, null, 2)}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await chmod(temporary, 0o600);
      if ((await stampOf()) !== stamp) {
        await rm(temporary, { force: true });
        return false;
      }
      await rename(temporary, await file());
      return true;
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  // One edit at a time: each reads the file, changes it and writes it back.
  let queue: Promise<unknown> = Promise.resolve();
  function edit(change: (raw: Raw & { targets: unknown[] }) => Promise<void>): Promise<void> {
    const mine = queue.then(async () => {
      for (let attempt = 0; attempt < EDIT_ATTEMPTS; attempt++) {
        const { raw, stamp } = await readRaw();
        await change(raw);
        if (await write(raw, stamp)) return;
      }
      throw new ConfigRefusal("config.json прямо сейчас меняет движок. Повтори через минуту.");
    });
    queue = mine.catch(() => {});
    return mine;
  }

  const find = (raw: { targets: unknown[] }, id: string): Raw => {
    const target = raw.targets.find((each) => isRaw(each) && each.id === id);
    if (target === undefined) throw new ConfigRefusal("Этой папки в списке уже нет.");
    return target as Raw;
  };

  return {
    async read(): Promise<Config> {
      const { raw, stored } = await readRaw();
      const seen = new Set<string>();
      const targets = raw.targets.flatMap((each) => {
        const target = isRaw(each) ? readTarget(each) : null;
        if (target === null || seen.has(target.id)) return [];
        seen.add(target.id);
        return [target];
      });
      const fixMode = FIX_MODES.find((mode) => mode === (raw.fixMode ?? "ask")) ?? null;
      return { stored, fixMode, targets };
    },

    setFixMode: (mode: FixMode) =>
      edit(async (raw) => {
        raw.fixMode = mode;
      }),

    add: (typed: string) =>
      edit(async (raw) => {
        const trimmed = typed.trim();
        if (/[\u0000-\u001f]/.test(trimmed)) throw new ConfigRefusal("В пути недопустимые символы.");
        if (!isAbsolute(trimmed) && trimmed !== "~" && !trimmed.startsWith("~/"))
          throw new ConfigRefusal("Нужен полный путь: /… или ~/…");
        const path = expandHome(trimmed);
        const info = await stat(path).catch(() => null);
        if (info === null) throw new ConfigRefusal("Такой папки нет.");
        if (!info.isDirectory()) throw new ConfigRefusal("Это файл, а нужна папка.");
        const real = await realpath(path);
        if (real === sep || (await samePlace(real, homedir())))
          throw new ConfigRefusal("Это слишком большая папка. Выбери папку проекта.");
        const known = raw.targets.filter(isRaw);
        for (const target of known)
          if (typeof target.path === "string" && (await samePlace(target.path, path)))
            throw new ConfigRefusal("Эта папка уже в списке.");
        const name = basename(path);
        const taken = new Set(known.map((target) => String(target.id)));
        raw.targets.push({ id: slug(name, taken), name, path, checks: ["packages", "code", "infra"], enabled: true });
      }),

    update: (id: string, next: { enabled?: boolean | undefined; checks?: CheckId[] | undefined }) =>
      edit(async (raw) => {
        const target = find(raw, id);
        if (next.enabled !== undefined) target.enabled = next.enabled;
        if (next.checks === undefined) return;
        if (next.checks.length === 0)
          throw new ConfigRefusal("Оставь хотя бы одну проверку или выключи папку целиком.");
        const before = Array.isArray(target.checks) ? (target.checks as unknown[]) : [];
        if (next.checks.includes("server") && !before.includes("server")) {
          let capable: string[];
          try {
            capable = await deps.serverCapable();
          } catch {
            throw new ConfigRefusal("Движок не ответил, поэтому проверку сервера сейчас не включить.");
          }
          const allowed = await Promise.all(capable.map((path) => samePlace(path, String(target.path))));
          if (!allowed.includes(true)) throw new ConfigRefusal("У этой папки нет сервера, который умеет проверять движок.");
        }
        target.checks = [...CHECKS.filter((check) => next.checks!.includes(check)), ...before.filter((check) => !isCheck(check))];
      }),

    remove: (id: string) =>
      edit(async (raw) => {
        const target = find(raw, id);
        raw.targets.splice(raw.targets.indexOf(target), 1);
      }),
  };
}
