// Finds a `questions` form (drawn by the reply-forms plugin) in a reply; see README.md.

function block(reply: string): string | null {
  let open: string | null = null;
  let body: string[] | null = null;
  for (const line of reply.slice(0, 40_000).split("\n")) {
    const [, fence, info = ""] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (fence === undefined) {
      body?.push(line);
      continue;
    }
    if (open === null) {
      open = fence;
      if (/^\s*questions\b/.test(info)) body = [];
    } else if (fence.startsWith(open) && info.trim() === "") {
      if (body) return body.join("\n");
      open = null;
    }
  }
  return body ? body.join("\n") : null;
}

/** True when the reply holds a form of its own, not one quoted inside another code block. */
export function hasQuestions(reply: string): boolean {
  return block(reply) !== null;
}

/** The question titles of the reply's form: null without a form, empty when they cannot be read. */
export function formTitles(reply: string): string[] | null {
  const body = block(reply);
  if (body === null) return null;
  try {
    const data: unknown = JSON.parse(body);
    const list = (data as { questions?: unknown }).questions;
    if (!Array.isArray(list)) return [];
    return list
      .slice(0, 8)
      .map((q) => (typeof q?.title === "string" ? q.title.replace(/\s+/g, " ").trim().slice(0, 200) : ""))
      .filter(Boolean);
  } catch {
    return [];
  }
}
