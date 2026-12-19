// Finds a `questions` form (drawn by the reply-forms plugin) in a reply; see README.md.

/** True when the reply holds a form of its own, not one quoted inside another code block. */
export function hasQuestions(reply: string): boolean {
  let open: string | null = null;
  for (const line of reply.split("\n")) {
    const [, fence, info = ""] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (fence === undefined) continue;
    if (open === null) {
      if (/^\s*questions\b/.test(info)) return true;
      open = fence;
    } else if (fence.startsWith(open) && info.trim() === "") open = null;
  }
  return false;
}
