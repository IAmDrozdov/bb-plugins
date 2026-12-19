// Ticket tag at the head of a chat's title: "TASK-101: fix login" → "[TASK-101] fix login".

/** Distinct ticket keys in the text, in order; `prefixes` is the setting, e.g. "TASK, OPS". */
export function ticketKeys(text: string, prefixes: string): string[] {
  const names = prefixes.split(/[\s,]+/).filter((name) => /^[a-z][a-z0-9_]*$/i.test(name));
  if (names.length === 0) return [];
  const found = text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.join("|")})-\\d+(?![\\p{L}\\p{N}])`, "giu"));
  return [...new Set(Array.from(found, ([key]) => key.toUpperCase()))];
}

/** The ticket a task is about; null when it names none or several with no single one in its first line. */
export function taskTicket(task: string, prefixes: string): string | null {
  for (const text of [task.trim().split("\n", 1)[0], task]) {
    const keys = ticketKeys(text, prefixes);
    if (keys.length === 1) return keys[0];
  }
  return null;
}

/** The title without the key where it only labels the title: at the head, or at the end. */
function withoutKey(title: string, key: string): string {
  return title
    .replace(new RegExp(`^(?:\\[${key}\\]|\\(${key}\\)|${key}(?![\\p{L}\\p{N}]))[\\s:·|,.—–-]*`, "iu"), "")
    .replace(new RegExp(`(?:^|[\\s:·|,—–-]+)(?:(?:для|по|к|в|for|on|in)\\s+)?[[(]?${key}[\\])]?$`, "iu"), "")
    .trim();
}

export function tagTitle(title: string, ticket: string | null, prefixes: string): string {
  const keys = ticketKeys(title, prefixes);
  const key = keys[0] ?? ticket;
  if (key === null || key === undefined) return title;
  if (title.startsWith(`[${key}]`)) return title;
  const rest = keys.length > 1 ? title : withoutKey(title, key);
  return rest === "" ? `[${key}]` : `[${key}] ${rest}`;
}
