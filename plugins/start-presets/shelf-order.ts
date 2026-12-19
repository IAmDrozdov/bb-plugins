// Group order around the sidebar's divider: active projects first, shelved ones after.

/** Storage key and realtime channel of the shelved project ids. */
export const SHELF = "shelf";

const PREFIX = "project:";

export function isArranged(order: readonly string[], shelved: ReadonlySet<string>): boolean {
  const first = order.findIndex((id) => shelved.has(id));
  return first === -1 || order.slice(first).every((id) => shelved.has(id));
}

/**
 * The thread list's `sectionOrder` with the shelved projects right after the last active one.
 * `projectIds` is the order on screen; in `sections`, "projects" stands for those not listed by key.
 */
export function arrangeSections(
  sections: readonly string[],
  projectIds: readonly string[],
  shelved: ReadonlySet<string>,
): string[] {
  const listed = new Set(sections);
  const unlisted = projectIds.map((id) => PREFIX + id).filter((key) => !listed.has(key));
  const expanded = sections.includes("projects")
    ? sections.flatMap((key) => (key === "projects" ? unlisted : [key]))
    : sections.toSpliced(sections.findLastIndex((key) => key.startsWith(PREFIX)) + 1, 0, ...unlisted);
  const isShelved = (key: string) => key.startsWith(PREFIX) && shelved.has(key.slice(PREFIX.length));
  const rest = expanded.filter((key) => !isShelved(key));
  const lastActive = rest.findLastIndex((key) => key.startsWith(PREFIX));
  const at = lastActive === -1 ? expanded.findIndex(isShelved) : lastActive + 1;
  return rest.toSpliced(at === -1 ? rest.length : at, 0, ...expanded.filter(isShelved));
}
