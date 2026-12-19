// The engine's command line: an argv array, never a shell, and one JSON object back.
import { access } from "node:fs/promises";
import { join } from "node:path";

export type Exec = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number },
) => Promise<{ stdout: string; stderr: string }>;

/** A refusal in the engine's own words, or a short reason why it did not run. */
export class EngineError extends Error {
  /** True when the engine started and gave no answer: it may have taken the command all the same. */
  unsure = false;
}

const unsure = (message: string) => Object.assign(new EngineError(message), { unsure: true });

export interface EngineDeps {
  /** This and the folder of records are null until the settings name them. */
  repo: () => Promise<string | null>;
  /** The engine's script, relative to the repository. */
  script: () => Promise<string>;
  folder: () => Promise<string | null>;
  exec: Exec;
  now: () => number;
}

const DESCRIBE_FRESH_MS = 60_000;
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : []);

export function createEngine(deps: EngineDeps) {
  const paths = async () => {
    const [repo, folder] = [await deps.repo(), await deps.folder()];
    if (repo === null || folder === null) throw new EngineError("Плагин не настроен: укажи в его настройках репозиторий движка и папку записей.");
    return { repo, folder, python: join(repo, ".venv", "bin", "python3"), script: join(repo, await deps.script()) };
  };

  function answer(stdout: string): Record<string, unknown> | null {
    try {
      const value: unknown = JSON.parse(stdout.trim());
      return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  async function run(command: string, ...args: string[]): Promise<Record<string, unknown>> {
    const { repo, folder, python, script } = await paths();
    for (const file of [script, python])
      if (!(await access(file).then(() => true, () => false))) throw new EngineError(`Движка проверок нет на месте: не найден файл ${file}. Проверь в настройках плагина репозиторий и путь к скрипту.`);
    // bb's own variables hold its tokens; the engine does not need them.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("BB_")));
    let stdout: string;
    let failure: unknown = null;
    try {
      ({ stdout } = await deps.exec(python, [script, command, ...args], {
        cwd: repo,
        env: { ...env, SECURITY_WATCH_STATE: folder },
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      }));
    } catch (error) {
      failure = error;
      stdout = typeof (error as { stdout?: unknown }).stdout === "string" ? (error as { stdout: string }).stdout : "";
    }
    const value = answer(stdout);
    if (typeof value?.error === "string") throw new EngineError(value.error.slice(0, 1000));
    if (failure !== null) {
      const { killed, code } = failure as { killed?: boolean; code?: unknown };
      // A word for a code: the engine did not even start.
      if (!killed && typeof code === "string") throw new EngineError(`Движок не запустился (${code}).`);
      throw unsure(killed ? "Движок не ответил за 30 секунд." : `Движок завершился с ошибкой (${String(code ?? "без кода")}) и не назвал причину.`);
    }
    if (value === null) throw unsure("Движок ответил не так, как ждёт плагин.");
    return value;
  }

  let described: { script: string; at: number; value: { serverCapable: string[]; fixable: string[] } } | null = null;

  return {
    approve: async (fixId: string) => void (await run("approve", fixId)),
    reject: async (fixId: string) => void (await run("reject", fixId)),
    async describe(): Promise<{ serverCapable: string[]; fixable: string[] }> {
      const { script } = await paths();
      if (described !== null && described.script === script && deps.now() - described.at < DESCRIBE_FRESH_MS) return described.value;
      const value = await run("describe");
      const read = { serverCapable: strings(value.serverCapable), fixable: strings(value.fixable) };
      described = { script, at: deps.now(), value: read };
      return read;
    },
  };
}
