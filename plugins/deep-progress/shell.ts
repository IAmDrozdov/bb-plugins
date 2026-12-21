// A linear reader of logged command lines: quotes, operators, redirects, one level of `sh -c`.

export type Segment = {
  words: string[];
  /** The operator after this command: `&&`, `||`, `;`, `|`, `&` or "" for the last one. */
  op: string;
  /** Output goes to a file other than /dev/null. */
  writes: boolean;
};

const MAX = 4000;
const SHELL = /(?:^|\/)(?:ba|z|da|k)?sh$/;

/** Splits a command line into simple commands. Null for what it cannot read safely. */
export function parse(line: string, depth = 0): Segment[] | null {
  if (line.length > MAX || /\$\(|`|<<|<\(|>\(/.test(line)) return null;
  const segments: Segment[] = [];
  let words: string[] = [];
  let word = "";
  let quoted = false;
  let writes = false;
  let redirect: "in" | "out" | null = null;
  let quote: "'" | '"' | null = null;
  const endWord = () => {
    if (word || quoted) {
      if (redirect === "out" && word !== "/dev/null") writes = true;
      if (redirect) redirect = null;
      else words.push(word);
    }
    word = "";
    quoted = false;
  };
  const endSegment = (op: string) => {
    endWord();
    if (redirect) return false;
    if (words.length) segments.push({ words, op, writes });
    else if (op === "&&" || op === "||" || op === "|") return false;
    words = [];
    writes = false;
    return true;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const next = line[i + 1];
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === "\\" && next !== undefined && '"\\$'.includes(next)) word += line[++i];
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      quoted = true;
    } else if (c === "\\") {
      if (next !== undefined && next !== "\n") word += next;
      i++;
    } else if (c === " " || c === "\t") endWord();
    else if (c === "\n" || c === ";") {
      if (!endSegment(";")) return null;
    } else if (c === "&" && next === ">") {
      endWord();
      redirect = "out";
      i += line[i + 2] === ">" ? 2 : 1;
    } else if (c === "&" || c === "|") {
      const op = next === c ? c + c : c;
      if (next === c || (c === "|" && next === "&")) i++;
      if (!endSegment(op)) return null;
    } else if (c === ">" || c === "<") {
      if (!quoted && /^\d+$/.test(word)) word = "";
      else endWord();
      if (next === "&" && /^[\d-]$/.test(line[i + 2] ?? "")) {
        i += 2; // `2>&1` copies a descriptor and writes no file
        continue;
      }
      redirect = c === ">" ? "out" : "in";
      if (next === ">" || next === "|" || next === "&") i++;
    } else word += c;
  }
  if (quote || !endSegment("")) return null;
  const last = segments[segments.length - 1];
  if (last && (last.op === "&&" || last.op === "||" || last.op === "|")) return null;
  if (last) last.op = "";
  // `/bin/zsh -lc '…'`: providers log the wrapper around the command that ran.
  if (depth === 0 && segments.length === 1) {
    const [shell, flag, inner, ...rest] = segments[0].words;
    if (SHELL.test(shell) && /^-[a-z]*c[a-z]*$/.test(flag ?? "") && inner !== undefined && !rest.length)
      return parse(inner, 1);
  }
  return segments;
}

/** Drops `VAR=value`, `env`, `time`, `nice`, `command` and `exec` before the program. */
export function program(words: string[]) {
  let i = 0;
  for (;;) {
    const w = words[i];
    if (w === undefined) break;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || w === "env" || w === "time" || w === "command" || w === "exec") i++;
    else if (w === "nice") i += words[i + 1] === "-n" ? 3 : 1;
    else break;
  }
  return words.slice(i);
}

/** `cd`, `export` and the like prepare a command and change no files. */
export function setup(words: string[]) {
  return ["cd", "pushd", "export", "set", "source", "."].includes(program(words)[0] ?? "");
}

/** One plain command with no pipes or lists, after leading `cd …&&`. */
export function single(line: string) {
  const segments = parse(line);
  if (!segments?.length) return null;
  let i = 0;
  while (i < segments.length - 1 && segments[i].op === "&&" && setup(segments[i].words)) i++;
  return i === segments.length - 1 ? program(segments[i].words) : null;
}

const READERS = new Set(
  (
    "cat ls head tail wc rg grep egrep fgrep jq sort uniq cut tr diff cmp stat file du df pwd echo printf date " +
    "which type true false test [ basename dirname realpath readlink uname whoami id ps lsof sleep column less " +
    "more tree nl od xxd hexdump shasum sha256sum md5 md5sum fd bat"
  ).split(" "),
);
// Git commands that leave the working tree as it is.
const GIT_KEEP = new Set(
  (
    "status diff log show rev-parse ls-files ls-tree blame grep describe cat-file merge-base shortlog reflog " +
    "add commit push fetch tag notes remote branch config"
  ).split(" "),
);

export function isBb(name: string | undefined) {
  return name !== undefined && (/(?:^|\/)bb$/.test(name) || name === "$BB_CLI" || name === "${BB_CLI}");
}

/** True when this simple command leaves the project's files alone: no writes, edits or unknown programs. */
export function reads({ words, writes }: Segment) {
  if (writes) return false;
  if (setup(words)) return true;
  const [name, ...args] = program(words);
  if (name === undefined) return true;
  if (name === "find") return !args.some((a) => /^-(?:delete|exec|execdir|ok|okdir|fprint)/.test(a));
  if (name === "sed") return args.includes("-n") && !args.some((a) => a.startsWith("-i"));
  if (READERS.has(name)) return true;
  if (name === "git") {
    let i = 0;
    while (i < args.length && args[i].startsWith("-")) i += args[i] === "-C" || args[i] === "-c" ? 2 : 1;
    return args[i] !== undefined && GIT_KEEP.has(args[i]);
  }
  if (isBb(name) || name === "open") return true;
  if (name === "gh") return !(args[0] === "pr" && args[1] === "checkout") && !(args[0] === "repo" && args[1] === "clone");
  return false;
}

/** True when no part of the line changes the project's files. */
export function readOnly(line: string) {
  const segments = parse(line);
  return !!segments?.length && segments.every(reads);
}
