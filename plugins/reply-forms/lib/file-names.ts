// Which inline code in a message names a file, and the lines it points at.
export type NamedFile = { name: string; lines: { start: number; end: number } | null };

const LINES = /(?::(\d{1,7})(?:[-–](\d{1,7})|:\d{1,5})?|#L(\d{1,7})(?:-L?(\d{1,7}))?)$/;
/** The part after the last dot holds a letter: `1.5` is no file. */
const EXTENSION = /\.(?=[\w-]*[a-z])[\w-]{1,10}$/i;

export const hasExtension = (name: string) => EXTENSION.test(name);

/** `cart/total.ts:12-20` as its name and lines. Null for a command, an address, a pattern or a plain word. */
export function fileNameOf(text: string): NamedFile | null {
  let name = text.trim();
  if (name.length < 3 || name.length > 400) return null;
  const at = LINES.exec(name);
  if (at !== null) name = name.slice(0, at.index);
  const whole = name.startsWith("/") || name.startsWith("~/");
  if (/[*?<>|"`\n]|:\/\//.test(name) || (!whole && /\s/.test(name))) return null;
  name = name.replace(/^(?:\.\/)+/, "");
  if (name.endsWith("/") || name.split("/").includes("..") || (!name.includes("/") && !hasExtension(name))) return null;
  const start = Number(at?.[1] ?? at?.[3] ?? 0);
  const end = Number(at?.[2] ?? at?.[4] ?? start);
  return { name, lines: start > 0 ? { start, end: Math.max(start, end) } : null };
}
