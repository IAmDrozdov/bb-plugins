// Finds the audit's runs in bb's own run list and keeps a place of ours beside each. It only adds elements.
/** Marks our place; the text that follows it is hidden by a rule that lives inside the place. */
const MARK = "data-security-watch-run";
/** How the engine ends a run's output, and what the first line of its error holds. */
const RUN_LINE = /(?:^|\s)[Пп]рогон (\d{8}T\d{6}Z)\b/gm;
const TEXTS = '[data-bb-plugin="automations"] pre';
const GOES = '[role="img"][aria-label="Running"]';

export interface Place {
  key: string;
  /** Null for a row of a run that goes: bb shows no text there yet. */
  id: string | null;
  host: HTMLElement;
}

interface Row {
  key: string;
  id: string | null;
  /** Put before the text, or after the row's own line when there is no text. */
  text: Element | null;
  line: Element | null;
}

/** Texts already read: bb keeps up to a megabyte of each run, and the page changes often. */
const read = new WeakMap<Element, { text: string; id: string | null }>();
function idOf(element: Element): string | null {
  const text = element.textContent ?? "";
  const known = read.get(element);
  if (known?.text === text) return known.id;
  const id = runIdIn(text);
  read.set(element, { text, id });
  return id;
}

/** The run a text belongs to. The last mention wins: a quoted headline can hold one too. */
export const runIdIn = (text: string): string | null => [...text.matchAll(RUN_LINE)].at(-1)?.[1] ?? null;

/** Hides the text beside a place for as long as the rule is on the screen. */
export const hidingRule = (key: string) => `[${MARK}="${key}"] + pre { display: none; }`;

function findRows(root: ParentNode): Row[] {
  const rows: Row[] = [];
  const times = new Map<string, number>();
  const lists = new Set<Element>();
  for (const text of Array.from(root.querySelectorAll(TEXTS))) {
    // The automation's script and our own logs are texts too.
    if (text.closest(`[${MARK}], [role="region"]`) !== null) continue;
    const id = idOf(text);
    if (id === null) continue;
    const nth = times.get(id) ?? 0;
    times.set(id, nth + 1);
    rows.push({ key: `${id}#${nth}`, id, text, line: null });
    const list = text.parentElement?.parentElement;
    if (list) lists.add(list);
  }
  // Only a list that holds audits: another automation can run at the same time. The newest such row is the one.
  [...lists].forEach((list, index) => {
    const goes = Array.from(list.children).find((row) => row.querySelector(":scope > pre") === null && row.querySelector(GOES) !== null);
    if (goes?.firstElementChild) rows.push({ key: `running#${index}`, id: null, text: null, line: goes.firstElementChild });
  });
  return rows;
}

/**
 * Calls `changed` with the places whenever the set of runs on the page changes. bb takes its list away for
 * a moment to read it again; the places wait for it, so what was opened stays open. Returns the cleanup.
 */
export function keepPlaces(root: HTMLElement, pluginId: string, changed: (places: Place[]) => void): () => void {
  const places = new Map<string, Place>();
  let known = "";
  const stop = () => {
    observer.disconnect();
    for (const { host } of places.values()) host.remove();
    places.clear();
  };
  const look = () => {
    const rows = findRows(root);
    const shown = new Set(rows.map(({ key }) => key));
    for (const { key, id, text, line } of rows) {
      let place = places.get(key);
      if (place === undefined) {
        const host = document.createElement("div");
        host.setAttribute(MARK, key);
        host.setAttribute("data-bb-plugin-root", "");
        host.setAttribute("data-bb-plugin", pluginId);
        places.set(key, (place = { key, id, host }));
      }
      if (text !== null && place.host.nextSibling !== text) text.before(place.host);
      if (line !== null && line.nextSibling !== place.host) line.after(place.host);
    }
    for (const { key, id, host } of places.values()) {
      if (shown.has(key)) continue;
      host.remove();
      if (id === null || rows.length > 0) places.delete(key);
    }
    const now = [...places.keys()].join();
    if (now === known) return;
    known = now;
    changed([...places.values()]);
  };
  const ours = ({ target }: MutationRecord) => (target instanceof Element ? target : target.parentElement)?.closest(`[${MARK}]`) != null;
  const observer = new MutationObserver((changes) => {
    try {
      if (!changes.every(ours)) look();
    } catch (error) {
      // A page we do not understand keeps bb's own texts.
      console.warn("security-watch: the run list is left as it is", error);
      stop();
      changed([]);
    }
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  look();
  return stop;
}
