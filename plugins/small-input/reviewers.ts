// The models of other providers that can review a chat: the setting `reviewers`, read by the server and by the page.
import type { Strings } from "./strings";

export interface Reviewer {
  /** The same model at another level is another reviewer. */
  id: string;
  provider: string;
  model: string;
  level: string;
  name: string;
  /** Without it the server takes the most careful mode the provider has for reading on its own. */
  permissionMode?: "accept-edits" | "auto" | "full";
}

const LEVELS: Record<string, string> = { xhigh: "Extra High" };
export const levelName = (level: string) => LEVELS[level] ?? level.charAt(0).toUpperCase() + level.slice(1);

const MODES = ["accept-edits", "auto", "full"] as const;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Throws with the reason: a reviewer left out in silence would look like a choice of the user. */
export function parseReviewers(text: string | undefined, words: Strings): Reviewer[] {
  if (!text?.trim()) return [];
  const list: unknown = JSON.parse(text);
  if (!Array.isArray(list)) throw new Error(words.noList);
  const reviewers = list.map((entry: unknown, index): Reviewer => {
    const field = (key: string) => {
      const value = isRecord(entry) ? entry[key] : undefined;
      if (typeof value !== "string" || !value.trim()) throw new Error(words.noField(index + 1, key));
      return value.trim();
    };
    const [provider, model, level] = [field("provider"), field("model"), field("level")];
    const { name, permissionMode } = entry as Record<string, unknown>;
    const mode = MODES.find((known) => known === permissionMode);
    if (permissionMode !== undefined && mode === undefined) throw new Error(words.wrongMode(index + 1, MODES.join(", ")));
    return {
      id: `${provider}/${model}/${level}`,
      provider,
      model,
      level,
      name: typeof name === "string" && name.trim() ? name.trim() : model,
      ...(mode && { permissionMode: mode }),
    };
  });
  return reviewers.filter(({ id }, index) => reviewers.findIndex((other) => other.id === id) === index);
}
