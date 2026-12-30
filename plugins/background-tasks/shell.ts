// A small shell reader: command text to a tree of pipelines, groups and loops, with source positions. Pure.

export type Part =
  | { kind: "text"; text: string; quoted: boolean }
  | { kind: "var"; name: string; fallback: string | null }
  /** A value known only when the command runs: `$(…)`, `$1`, arithmetic. `inner` is a substitution's own command. */
  | { kind: "opaque"; raw: string; inner: string | null };

export interface Word {
  start: number;
  end: number;
  parts: Part[];
}

export interface Redirect {
  op: string;
  fd: number | null;
  target: Word;
  heredoc: { text: string; delimiter: string } | null;
}

interface Span {
  start: number;
  end: number;
}
export interface Simple extends Span {
  type: "simple";
  assigns: { name: string; value: Word }[];
  words: Word[];
  redirects: Redirect[];
}
export interface Group extends Span {
  type: "group";
  /** `( … )` runs in a shell of its own; `{ …; }` in the one around it. */
  own: boolean;
  body: Pipeline[];
  redirects: Redirect[];
}
/** A loop or a condition; `head` is its first line, and the test's commands come first in `body`. */
export interface Block extends Span {
  type: "block";
  kind: "loop" | "branch";
  head: string;
  variable: { name: string; values: Word[] } | null;
  body: Pipeline[];
  redirects: Redirect[];
}
export interface FunctionNode extends Span {
  type: "function";
  name: string;
  body: Node;
}
export type Node = Simple | Group | Block | FunctionNode;

export interface Pipeline extends Span {
  stages: Node[];
  /** How it follows the pipeline before it. */
  joiner: "then" | "and" | "or";
  /** Ends in `&`, alone or as part of an `a && b &` chain. */
  background: boolean;
}

export class ShellSyntaxError extends Error {}

const RESERVED = new Set(["do", "done", "then", "else", "elif", "fi", "esac", "}"]);
const isSpace = (char: string | undefined) => char === " " || char === "\t";
const endsWord = (char: string | undefined) => char === undefined || /[\s;|&()<>]/.test(char);

export function parseShell(source: string): Pipeline[] {
  return new Parser(source).program();
}

class Parser {
  private at = 0;
  private depth = 0;
  private readonly heredocs: { redirect: Redirect; delimiter: string; strip: boolean }[] = [];

  constructor(private readonly source: string) {}

  program(): Pipeline[] {
    const list = this.list(new Set());
    this.blank();
    if (this.at < this.source.length) this.fail();
    return list;
  }

  private fail(): never {
    throw new ShellSyntaxError(`unexpected text at ${this.at}`);
  }

  private nested<T>(read: () => T): T {
    if (++this.depth > 40) this.fail();
    const value = read();
    this.depth--;
    return value;
  }

  private looking(text: string): boolean {
    return this.source.startsWith(text, this.at);
  }

  /** Spaces, escaped line ends and comments; not line ends. */
  private spaces() {
    for (;;) {
      if (isSpace(this.source[this.at])) this.at++;
      else if (this.looking("\\\n")) this.at += 2;
      else if (this.source[this.at] === "#" && (this.at === 0 || /[\s;|&()]/.test(this.source[this.at - 1]!))) {
        while (this.at < this.source.length && this.source[this.at] !== "\n") this.at++;
      } else return;
    }
  }

  /** A line end, after which the waiting heredoc bodies follow. */
  private lineEnd() {
    this.at++;
    for (const { redirect, delimiter, strip } of this.heredocs.splice(0)) {
      const lines: string[] = [];
      while (this.at < this.source.length) {
        const end = this.source.indexOf("\n", this.at);
        const line = this.source.slice(this.at, end === -1 ? undefined : end);
        this.at = end === -1 ? this.source.length : end + 1;
        if ((strip ? line.replace(/^\t+/, "") : line) === delimiter) break;
        lines.push(strip ? line.replace(/^\t+/, "") : line);
      }
      redirect.heredoc = { text: lines.join("\n"), delimiter };
    }
  }

  private blank() {
    for (;;) {
      this.spaces();
      if (this.source[this.at] === "\n") this.lineEnd();
      else if (this.looking("\r\n")) this.at++;
      else return;
    }
  }

  /** The bare word at the cursor, without taking it. */
  private peekWord(): string {
    return /^[A-Za-z_{}!][\w]*|^\[\[/.exec(this.source.slice(this.at, this.at + 80))?.[0] ?? "";
  }

  private isKeyword(word: string): boolean {
    return this.peekWord() === word && endsWord(this.source[this.at + word.length]);
  }

  private keyword(word: string) {
    this.blank();
    if (!this.isKeyword(word)) this.fail();
    this.at += word.length;
  }

  private atStop(stops: ReadonlySet<string>): boolean {
    const char = this.source[this.at];
    if (char === undefined || char === ")") return true;
    if (this.looking(";;")) return true;
    const word = this.peekWord();
    return (stops.has(word) || RESERVED.has(word)) && endsWord(this.source[this.at + word.length]);
  }

  private list(stops: ReadonlySet<string>): Pipeline[] {
    const items: Pipeline[] = [];
    let joiner: Pipeline["joiner"] = "then";
    for (;;) {
      this.blank();
      if (this.atStop(stops)) return items;
      const item = this.pipeline(joiner);
      items.push(item);
      this.spaces();
      joiner = "then";
      if (this.looking("&&")) {
        this.at += 2;
        joiner = "and";
      } else if (this.looking("||")) {
        this.at += 2;
        joiner = "or";
      } else if (this.looking(";;")) return items;
      else if (this.source[this.at] === ";") this.at++;
      else if (this.source[this.at] === "&") {
        this.at++;
        for (let index = items.length - 1; ; index--) {
          items[index]!.background = true;
          if (items[index]!.joiner === "then") break;
        }
      } else if (this.source[this.at] === "\n") this.lineEnd();
      else if (!this.atStop(stops)) this.fail();
    }
  }

  private pipeline(joiner: Pipeline["joiner"]): Pipeline {
    const start = this.at;
    if (this.isKeyword("!")) {
      this.at++;
      this.spaces();
    }
    const stages = [this.command()];
    for (;;) {
      this.spaces();
      if (this.source[this.at] !== "|" || this.looking("||")) break;
      this.at += this.looking("|&") ? 2 : 1;
      this.blank();
      stages.push(this.command());
    }
    return { start, end: stages[stages.length - 1]!.end, stages, joiner, background: false };
  }

  private command(): Node {
    return this.nested(() => {
      const start = this.at;
      const word = this.peekWord();
      if (this.looking("((")) return this.arithmetic(start);
      if (this.source[this.at] === "(") {
        this.at++;
        const body = this.list(new Set());
        if (this.source[this.at] !== ")") this.fail();
        this.at++;
        return this.closed({ type: "group", own: true, start, end: this.at, body, redirects: [] });
      }
      if (this.isKeyword("{")) {
        this.at++;
        const body = this.list(new Set(["}"]));
        this.keyword("}");
        return this.closed({ type: "group", own: false, start, end: this.at, body, redirects: [] });
      }
      if (this.isKeyword("for") || this.isKeyword("select")) return this.forLoop(start, word);
      if (this.isKeyword("while") || this.isKeyword("until")) {
        this.at += word.length;
        const test = this.list(new Set(["do"]));
        const head = this.headOf(start);
        this.keyword("do");
        const body = this.list(new Set(["done"]));
        this.keyword("done");
        return this.closed({ type: "block", kind: "loop", head, variable: null, start, end: this.at, body: [...test, ...body], redirects: [] });
      }
      if (this.isKeyword("if")) return this.condition(start);
      if (this.isKeyword("case")) return this.choice(start);
      if (this.isKeyword("[[")) return this.test(start);
      const named = /^(?:function[ \t]+)?([A-Za-z_][\w-]*)[ \t]*\([ \t]*\)\s*|^function[ \t]+([A-Za-z_][\w-]*)\s*(?=\{)/.exec(this.source.slice(this.at, this.at + 200));
      if (named !== null) {
        this.at += named[0].length;
        const body = this.command();
        return { type: "function", name: (named[1] ?? named[2])!, start, end: this.at, body };
      }
      return this.simple(start);
    });
  }

  private headOf(start: number): string {
    // Without the look behind, a long run of spaces in the middle is tried from each of them.
    return this.source.slice(start, this.at).replace(/(?<![;\s])[;\s]+$/, "");
  }

  /** Takes the redirects written after a closing bracket or keyword. */
  private closed<T extends Group | Block>(node: T): T {
    for (;;) {
      this.spaces();
      const redirect = this.redirect();
      if (redirect === null) return node;
      node.redirects.push(redirect);
      node.end = redirect.target.end;
    }
  }

  private arithmetic(start: number): Simple {
    this.skipBalanced();
    return { type: "simple", start, end: this.at, assigns: [], words: [], redirects: [] };
  }

  private forLoop(start: number, word: string): Block {
    this.at += word.length;
    this.spaces();
    let variable: Block["variable"] = null;
    if (this.looking("((")) this.skipBalanced();
    else {
      const name = this.peekWord();
      if (name === "") this.fail();
      this.at += name.length;
      variable = { name, values: [] };
      this.blank();
      if (this.isKeyword("in")) {
        this.at += 2;
        for (;;) {
          this.spaces();
          if (/[;\n&]/.test(this.source[this.at] ?? ";")) break;
          variable.values.push(this.word());
        }
      }
    }
    const head = this.headOf(start);
    this.spaces();
    if (this.source[this.at] === ";") this.at++;
    this.keyword("do");
    const body = this.list(new Set(["done"]));
    this.keyword("done");
    return this.closed({ type: "block", kind: "loop", head, variable, start, end: this.at, body, redirects: [] });
  }

  private condition(start: number): Block {
    this.at += 2;
    const body = this.list(new Set(["then"]));
    const head = this.headOf(start);
    this.keyword("then");
    for (;;) {
      body.push(...this.list(new Set(["elif", "else", "fi"])));
      if (this.isKeyword("elif")) {
        this.at += 4;
        body.push(...this.list(new Set(["then"])));
        this.keyword("then");
      } else if (this.isKeyword("else")) this.at += 4;
      else break;
    }
    this.keyword("fi");
    return this.closed({ type: "block", kind: "branch", head, variable: null, start, end: this.at, body, redirects: [] });
  }

  private choice(start: number): Block {
    this.at += 4;
    this.spaces();
    this.word();
    const head = this.headOf(start);
    this.keyword("in");
    const body: Pipeline[] = [];
    for (;;) {
      this.blank();
      if (this.isKeyword("esac")) break;
      if (this.source[this.at] === "(") this.at++;
      // The pattern: words and bars up to its bracket.
      for (;;) {
        this.spaces();
        if (this.source[this.at] === "|") this.at++;
        else if (this.source[this.at] === ")") break;
        else this.word();
      }
      this.at++;
      body.push(...this.list(new Set(["esac"])));
      if (this.looking(";;")) this.at += 2;
    }
    this.keyword("esac");
    return this.closed({ type: "block", kind: "branch", head, variable: null, start, end: this.at, body, redirects: [] });
  }

  /** `[[ … ]]`, kept as one opaque test. */
  private test(start: number): Simple {
    const end = this.source.indexOf("]]", this.at);
    if (end === -1) this.fail();
    this.at = end + 2;
    return { type: "simple", start, end: this.at, assigns: [], words: [textWord("[[", start)], redirects: [] };
  }

  private simple(start: number): Simple {
    const node: Simple = { type: "simple", start, end: start, assigns: [], words: [], redirects: [] };
    for (;;) {
      this.spaces();
      const char = this.source[this.at];
      const redirect = this.redirect();
      if (redirect !== null) {
        node.redirects.push(redirect);
        node.end = redirect.target.end;
        continue;
      }
      if (char === undefined || /[\n;|&()]/.test(char)) break;
      const assign = node.words.length > 0 ? null : /^([A-Za-z_]\w*)\+?=/.exec(this.source.slice(this.at, this.at + 100));
      if (assign !== null) {
        this.at += assign[0].length;
        if (this.source[this.at] === "(") {
          const from = this.at;
          this.skipBalanced();
          node.assigns.push({ name: assign[1]!, value: { start: from, end: this.at, parts: [opaque(this.source.slice(from, this.at))] } });
        } else node.assigns.push({ name: assign[1]!, value: this.word(true) });
      } else node.words.push(this.word());
      node.end = this.at;
    }
    if (node.end === start) this.fail();
    return node;
  }

  private redirect(): Redirect | null {
    const match = /^(\d*)(&>>|&>|<<<|<<-|<<|<>|>>|>\||>&|<&|>|<)/.exec(this.source.slice(this.at, this.at + 12));
    // `<(…)` and `>(…)` are words.
    if (match === null || /^\d*[<>]\(/.test(this.source.slice(this.at, this.at + 12))) return null;
    this.at += match[0].length;
    this.spaces();
    const target = this.word();
    const op = match[2]!;
    const redirect: Redirect = { op, fd: match[1] === "" ? null : Number(match[1]), target, heredoc: null };
    if (op === "<<" || op === "<<-") {
      const delimiter = target.parts.map((part) => (part.kind === "text" ? part.text : part.kind === "var" ? `$${part.name}` : part.raw)).join("");
      this.heredocs.push({ redirect, delimiter, strip: op === "<<-" });
    }
    return redirect;
  }

  /** One word; an assignment's value may be empty. */
  private word(mayBeEmpty = false): Word {
    const start = this.at;
    const parts: Part[] = [];
    const add = (text: string, quoted: boolean) => {
      const last = parts[parts.length - 1];
      if (last?.kind === "text" && last.quoted === quoted) last.text += text;
      else parts.push({ kind: "text", text, quoted });
    };
    for (;;) {
      const char = this.source[this.at];
      if (char === undefined || /[\s;|&()]/.test(char)) break;
      if (char === "<" || char === ">") {
        if (this.source[this.at + 1] !== "(") break;
        const from = this.at++;
        this.skipBalanced();
        parts.push(opaque(this.source.slice(from, this.at), this.source.slice(from + 2, this.at - 1)));
      } else if (char === "\\") {
        if (this.source[this.at + 1] === "\n") this.at += 2;
        else {
          add(this.source[this.at + 1] ?? "", true);
          this.at += 2;
        }
      } else if (char === "'") {
        const end = this.source.indexOf("'", this.at + 1);
        if (end === -1) this.fail();
        add(this.source.slice(this.at + 1, end), true);
        this.at = end + 1;
      } else if (char === '"') this.doubleQuoted(parts, add);
      else if (char === "$" && this.source[this.at + 1] === "'") {
        const end = /^\$'(?:[^'\\]|\\[^])*'/.exec(this.source.slice(this.at))?.[0];
        if (end === undefined) this.fail();
        add(end.slice(2, -1).replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\(.)/g, "$1"), true);
        this.at += end.length;
      } else if (char === "$" || char === "`") parts.push(...this.expansion());
      else {
        add(char, false);
        this.at++;
      }
    }
    if (this.at === start && !mayBeEmpty) this.fail();
    return { start, end: this.at, parts };
  }

  private doubleQuoted(parts: Part[], add: (text: string, quoted: boolean) => void) {
    this.at++;
    add("", true);
    for (;;) {
      const char = this.source[this.at];
      if (char === undefined) this.fail();
      if (char === '"') {
        this.at++;
        return;
      }
      if (char === "\\") {
        const next = this.source[this.at + 1] ?? "";
        if (next !== "\n") add(/["\\$`]/.test(next) ? next : char + next, true);
        this.at += 2;
      } else if (char === "$" || char === "`") parts.push(...this.expansion());
      else {
        add(char, true);
        this.at++;
      }
    }
  }

  private expansion(): Part[] {
    return this.nested(() => this.expanded());
  }

  private expanded(): Part[] {
    const start = this.at;
    const rest = this.source.slice(start, start + 200);
    if (rest[0] === "`") {
      const end = /^`(?:[^`\\]|\\[^])*`/.exec(this.source.slice(start))?.[0];
      if (end === undefined) this.fail();
      this.at += end.length;
      return [opaque(end, end.slice(1, -1))];
    }
    if (rest.startsWith("$((")) {
      this.at++;
      this.skipBalanced();
      return [opaque(this.source.slice(start, this.at))];
    }
    if (rest.startsWith("$(")) {
      this.at++;
      this.skipBalanced();
      return [opaque(this.source.slice(start, this.at), this.source.slice(start + 2, this.at - 1))];
    }
    if (rest.startsWith("${")) {
      const plain = /^\$\{([A-Za-z_]\w*)(?::?-([^}$`"']*))?\}/.exec(rest);
      if (plain !== null) {
        this.at += plain[0].length;
        return [{ kind: "var", name: plain[1]!, fallback: plain[2] ?? null }];
      }
      this.at++;
      this.skipBalanced();
      return [opaque(this.source.slice(start, this.at))];
    }
    const name = /^\$([A-Za-z_]\w*)/.exec(rest);
    if (name !== null) {
      this.at += name[0].length;
      return [{ kind: "var", name: name[1]!, fallback: null }];
    }
    if (/^\$[\d@*#?$!-]/.test(rest)) {
      this.at += 2;
      return [opaque(rest.slice(0, 2))];
    }
    this.at++;
    return [{ kind: "text", text: "$", quoted: true }];
  }

  /** Moves past a bracketed run at the cursor, minding quotes and nesting. */
  private skipBalanced() {
    const closers: string[] = [];
    const start = this.at;
    while (this.at < this.source.length) {
      const char = this.source[this.at]!;
      if (char === "\\") this.at++;
      else if (char === "'") {
        const end = this.source.indexOf("'", this.at + 1);
        if (end === -1) this.fail();
        this.at = end;
      } else if (char === '"') {
        this.doubleQuoted([], () => undefined);
        continue;
      } else if (char === "(") closers.push(")");
      else if (char === "{") closers.push("}");
      else if (char === closers[closers.length - 1]) {
        closers.pop();
        if (closers.length === 0) {
          this.at++;
          return;
        }
      }
      this.at++;
    }
    this.at = start;
    this.fail();
  }
}

const opaque = (raw: string, inner: string | null = null): Part => ({ kind: "opaque", raw, inner });
const textWord = (text: string, start: number): Word => ({ start, end: start + text.length, parts: [{ kind: "text", text, quoted: false }] });
