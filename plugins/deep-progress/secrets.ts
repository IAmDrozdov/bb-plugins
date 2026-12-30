// Hides passwords, tokens and keys in text that goes to Claude. After a name and a colon the rest of the phrase goes.

const HIDDEN = "…";

/** A value may follow without a colon: "the password is hunter2". */
const NAMES = String.raw`(?:api|апи)[ -]?ключ\p{L}{0,3}|секретн\p{L}{1,3} ключ\p{L}{0,3}|ключ\p{L}{0,3} доступа|(?:api|access|private|secret|signing|encryption)[ _-]?keys?|passwords?|passwd|passphrases?|passcodes?|secrets?|tokens?|парол\p{L}{0,3}|секрет\p{L}{0,3}|токен\p{L}{0,3}`;
/** Everyday words too: they need a colon or an equals sign. */
const SHORT = String.raw`(?<![\p{L}\d])(?:pass|pwd|pw|bearer|cookies?|creds?|credentials?|keys?|ключ\p{L}{0,3})(?![\p{L}\d])`;
/** Whose it is: "for user1", "(staging)", "от базы". */
const OWNER = String.raw`(?:\s*\([^)\n]{1,40}\)|(?:\s+[а-яё]{2,20}){1,2}(?=\s*[:=])|\s+(?:for|of|to|on|in|at|от|для|к|на|в|у)\s[^\n:=]{1,40}?)?`;
const LINK = String.raw`\s*(?::=|=>|->|={1,3}|:)`;
const NAMED = new RegExp(`(${NAMES}|${SHORT})(?:_\\w{0,40})?["'\`*]{0,3}(?:${OWNER}(${LINK}))?`, "giu");
/** The next name with a value of its own. */
const NEXT = new RegExp(`(?:${NAMES}|${SHORT})(?:_\\w{0,40})?["'\`*]{0,3}${OWNER}${LINK}`, "iu");
const FLAG = new RegExp(`((?:^|\\s)--?[\\w-]{0,40}(?:${NAMES}|pass|pwd)[\\w-]{0,40}(?:\\s+|=))(?!-)("[^"\\n]*"|'[^'\\n]*'|\\S+)`, "giu");

/** First words of a sentence about passwords, types, and terms that only look random. */
const ORDINARY = new Set(
  (
    "a an the it its is are was were be this that these those they we you i he she if when while after before until and or but not no never only " +
    "must should can cannot may will do does don't in on at of to from for with without by as add use make let show hide check keep fix remove " +
    "delete store save send read reset change update create test allow require instead refresh rename move raise " +
    "token tokens auth authentication authorization header headers scheme format prefix value values credentials " +
    "string number boolean object any unknown null undefined none nil true false required optional empty missing invalid expired " +
    "base32 base64 oauth oauth2 sha1 sha256 sha512 hs256 rs256 es256 utf8 utf-8 http2"
  ).split(" "),
);

const bare = (word: string) => word.replace(/^[^\p{L}\p{N}]+/u, "").replace(/[.,;:!?)\]}"'`»]+$/, "");
const ordinary = (word: string) => word === HIDDEN || ORDINARY.has(bare(word).toLowerCase());
/** Letters mixed with digits or signs, or a long run of mixed case. A path is not a password. */
const random = (word: string) =>
  !ordinary(word) &&
  !/\/|\.\p{L}{1,5}$/u.test(word) &&
  ((word.length >= 6 && /\p{L}/u.test(word) && /[\d#$%^&*~]/.test(word)) || (word.length >= 16 && /[a-z]/.test(word) && /[A-Z]/.test(word.slice(1))));

/** A sentence, not a value: "Token: refresh it on the server", "Пароль: добавить поле". */
function sentence(text: string) {
  const words = text.trim().split(/\s+/);
  if (words.some((word) => random(bare(word)))) return false;
  return !words[0] || ordinary(words[0]) || (words.length > 1 && /^[а-яё-]+$/i.test(words[0]) && /^[а-яё-]+[.,;!?]?$/i.test(words[1]!));
}

/** Where the phrase ends: a sign with a space after it, or the line. */
function endOf(text: string, from: number, pattern: RegExp) {
  pattern.lastIndex = from;
  return pattern.exec(text)?.index ?? text.length;
}

function maskNamed(text: string) {
  let out = "";
  let from = 0;
  const hide = (start: number, end: number) => {
    out += text.slice(from, start) + HIDDEN;
    from = NAMED.lastIndex = end;
  };
  NAMED.lastIndex = 0;
  for (let m = NAMED.exec(text); m; m = NAMED.exec(text)) {
    const [all, name, link] = m;
    const after = m.index + all.length;
    if (link === undefined) {
      // Only what looks like a value, in the next words of the phrase.
      if (/^(pass|pwd?|bearer|cookie|cred|key|ключ)/i.test(name) && !/^passw|^passp|^passc/i.test(name)) continue;
      const window = text.slice(after, after + 80);
      const phrase = window.slice(0, endOf(window, 0, /[.,;!?](?=\s)|\n/g));
      const near = phrase.slice(0, NEXT.exec(phrase)?.index);
      const number = /^\s+(?:(?:is|was|это)\s+)?(?:[-–—]\s+)?(\d{4,})(?!\S*\p{L})/iu.exec(near);
      const word = number?.[1] ?? near.split(/\s+/).map(bare).find(random);
      if (word) hide(after + near.indexOf(word), after + near.indexOf(word) + word.length);
      continue;
    }
    const start = after + /^[ \t]*/.exec(text.slice(after, after + 200))![0].length;
    const list = /s$|^pass(?!word|wd)|^cred|^cookie/i.test(name) && !/^pass$/i.test(name);
    const stop = list ? /\n/g : /[.,;!?](?=\s)|\n/g;
    const begin = text.slice(start, start + 200);
    const value = begin.slice(0, endOf(begin, 0, stop));
    const quoted = /^(["'`])[^\n]*?\1(?=[\s,;.)\]}]|$)|^«[^»\n]*»/.exec(text.slice(start, start + 2000));
    const assigned = link === "=" && start === after;
    const plain = quoted ? ordinary(quoted[0]) : assigned ? ordinary(value.split(/\s/, 1)[0]!) : sentence(value);
    if (/^(keys?|ключ\p{L}{0,3})$/iu.test(name) ? !value.split(/\s+/).map(bare).some(random) : plain) {
      NAMED.lastIndex = m.index + name.length; // the value may be the next name
      continue;
    }
    if (quoted) hide(start, start + quoted[0].length);
    // `NAME=value command`: in a shell the value ends at the space.
    else if (!list && assigned) hide(start, endOf(text, start, /\s/g));
    else hide(start, endOf(text, start, stop));
  }
  return out + text.slice(from);
}

export function maskSecrets(text: string) {
  const known = text
    .replace(/-----BEGIN [^-]{0,60}-----[^]*?(?:-----END [^-]{0,60}-----|$)/g, HIDDEN)
    .replace(/\b[a-z][a-z\d+.-]{1,20}:\/\/\S+/gi, HIDDEN)
    .replace(/(\bauthorization["']?\s{0,5}[:=]\s{0,5}["']?)((?:bearer|basic|token|digest)\s{1,5})?([^\s"',]+)/gi, (all, name: string, scheme: string | undefined, value: string) =>
      !scheme && ordinary(value) ? all : name + HIDDEN,
    )
    .replace(/\b(bearer\s{1,5})([\w.~+/=-]+)/gi, (all, scheme: string, value: string) => (ordinary(value) ? all : scheme + HIDDEN))
    .replace(/(\bbasic\s{1,5})[^\s:]{1,80}:\S+/gi, `$1${HIDDEN}`)
    .replace(/((?:^|\s)(?:-u|--user)(?:\s{1,5}|=)?)("[^"\n]*:[^"\n]*"|'[^'\n]*:[^'\n]*'|[^\s:]{1,80}:\S+)/g, `$1${HIDDEN}`)
    .replace(/(\bsshpass\s{1,5}-p\s{0,5}|\b(?:mysql|mariadb)\w{0,10}\b[^\n]{0,200}?\s-p(?=\S))("[^"\n]*"|'[^'\n]*'|\S+)/g, `$1${HIDDEN}`)
    .replace(FLAG, `$1${HIDDEN}`)
    .replace(/\b(?:[sprw]k[-_](?=[\w-]*\d)|gh[a-z]_|github_pat_|glpat-|xox[a-z]-|AKIA|ASIA|AIza|eyJ)[\w.-]{8,}/g, HIDDEN)
    .replace(/[\w+/=-]{32,}/g, (run) => (/\d/.test(run) && (!run.includes("/") || (/[a-z]/.test(run) && /[A-Z]/.test(run))) ? HIDDEN : run));
  return maskNamed(known);
}
