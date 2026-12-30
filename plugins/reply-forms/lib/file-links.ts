// Marks file names in a thread's messages as links. bb links a path it finds in the thread's folder; this adds bare names and reports.
import { fileNameOf, type NamedFile } from "./file-names.ts";
import type { FileTarget } from "./find-files.ts";

const LINK = "data-file-link";
/** A name not found may be a file that is written a moment later. After these waits only a change in the messages asks again. */
const MISS_WAITS_MS = [4_000, 15_000, 60_000];
/** A file found may be moved or deleted. */
const FOUND_MS = 5 * 60_000;
const SETTLE_MS = 120;
/** The most names in one question. */
const MOST = 60;

type Known = { target: FileTarget | null; misses: number; at: number };
const dueAt = ({ target, misses, at }: Known) => at + (target === null ? MISS_WAITS_MS[Math.min(misses, MISS_WAITS_MS.length) - 1]! : FOUND_MS);

type Options = {
  find: (names: string[]) => Promise<ReadonlyArray<FileTarget | null>>;
  open: (target: FileTarget, lines: NamedFile["lines"]) => void;
};

/** The thread pane around a node of its header rows: the nearest ancestor that holds a thread window. */
export function paneOf(node: Element): Element | null {
  for (let element = node.parentElement; element !== null; element = element.parentElement) {
    if (element.querySelector("[data-thread-window]") !== null) return element;
  }
  return null;
}

function touchesCode({ target, addedNodes }: MutationRecord): boolean {
  if ((target instanceof Element ? target : target.parentElement)?.tagName === "CODE") return true;
  return Array.from(addedNodes).some((node) => node instanceof Element && (node.tagName === "CODE" || node.getElementsByTagName("code").length > 0));
}

function unlink(code: HTMLElement) {
  if (!code.hasAttribute(LINK)) return;
  for (const name of [LINK, "role", "tabindex", "title"]) code.removeAttribute(name);
}

/** Links the names in one pane. Returns what takes the links away. */
export function linkFiles(pane: Element, threadId: string, { find, open }: Options): () => void {
  const known = new Map<string, Known>();
  const asking = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const codes = () => Array.from(pane.querySelectorAll<HTMLElement>(`[data-timeline-row-id^="${CSS.escape(threadId)}:"] :not(pre, a, button) > code`));

  function show(code: HTMLElement, named: NamedFile | null) {
    const target = named === null ? null : (known.get(named.name)?.target ?? null);
    if (target === null || code.closest("pre, a, button") !== null) return unlink(code);
    if (code.getAttribute(LINK) === named!.name) return;
    code.setAttribute(LINK, named!.name);
    code.setAttribute("role", "link");
    code.tabIndex = 0;
    code.title = target.path;
  }

  function learn(name: string, target: FileTarget | null) {
    known.set(name, { target, misses: target === null ? (known.get(name)?.misses ?? 0) + 1 : 0, at: Date.now() });
  }

  function scan() {
    timer = undefined;
    clearTimeout(again);
    const now = Date.now();
    const names = new Set<string>();
    let next = Infinity;
    for (const code of codes()) {
      const named = fileNameOf(code.textContent ?? "");
      if (named !== null) {
        const last = known.get(named.name);
        if (!asking.has(named.name)) {
          if (last === undefined || dueAt(last) <= now) names.add(named.name);
          else if (last.target === null && last.misses <= MISS_WAITS_MS.length) next = Math.min(next, dueAt(last));
        }
      }
      show(code, named);
    }
    if (next !== Infinity) again = setTimeout(schedule, next - now);
    const ask = [...names].slice(0, MOST);
    if (ask.length === 0) return;
    ask.forEach((name) => asking.add(name));
    find(ask)
      .then(
        (targets) => ask.forEach((name, at) => learn(name, targets[at] ?? null)),
        // No answer says nothing about the files.
        () => ask.forEach((name) => learn(name, known.get(name)?.target ?? null)),
      )
      .finally(() => {
        ask.forEach((name) => asking.delete(name));
        if (!stopped) schedule();
      });
  }
  const schedule = () => {
    timer ??= setTimeout(scan, SETTLE_MS);
  };

  const observer = new MutationObserver((records) => {
    if (timer === undefined && records.some(touchesCode)) schedule();
  });
  observer.observe(pane, { childList: true, characterData: true, subtree: true });

  function activate(event: Event) {
    if (event instanceof KeyboardEvent && event.key !== "Enter") return;
    const code = event.target instanceof Element ? event.target.closest<HTMLElement>(`[${LINK}]`) : null;
    const named = code === null ? null : fileNameOf(code.textContent ?? "");
    const target = named === null ? null : (known.get(named.name)?.target ?? null);
    // A drag over the name selects it.
    if (target === null || (event instanceof MouseEvent && window.getSelection()?.isCollapsed === false)) return;
    event.preventDefault();
    open(target, named!.lines);
  }
  pane.addEventListener("click", activate);
  pane.addEventListener("keydown", activate);
  scan();

  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(again);
    observer.disconnect();
    pane.removeEventListener("click", activate);
    pane.removeEventListener("keydown", activate);
    pane.querySelectorAll<HTMLElement>(`[${LINK}]`).forEach(unlink);
  };
}
