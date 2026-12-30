// bb's error rows on screen. All of bb's markup this plugin relies on is here and in app.css.
export interface ErrorRow {
  element: HTMLElement;
  threadId: string;
  seq: number;
}

/** bb's id of an error row is `<threadId>:error:<event sequence>`. */
const ROW = '[data-timeline-row-id*=":error:"]';

export function readErrorRows(): ErrorRow[] {
  return [...document.querySelectorAll<HTMLElement>(ROW)].flatMap((element) => {
    const match = /([^:]+):error:(\d+)$/.exec(element.dataset.timelineRowId ?? "");
    return match === null ? [] : [{ element, threadId: match[1]!, seq: Number(match[2]) }];
  });
}

export const sameRows = (a: ErrorRow[], b: ErrorRow[]) =>
  a.length === b.length &&
  a.every(({ element, threadId, seq }, i) => element === b[i]!.element && threadId === b[i]!.threadId && seq === b[i]!.seq);

const holdsRow = (node: Node) =>
  node instanceof HTMLElement && (node.matches(ROW) || (node.firstElementChild !== null && node.querySelector(ROW) !== null));

/** Calls back in the next frame after an error row came or went. */
export function watchErrorRows(changed: () => void): () => void {
  let frame = 0;
  const observer = new MutationObserver((changes) => {
    if (frame !== 0) return;
    const found = changes.some(
      ({ type, target, addedNodes, removedNodes }) =>
        !(target instanceof SVGElement) &&
        (type === "attributes" || [...addedNodes].some(holdsRow) || [...removedNodes].some(holdsRow)),
    );
    if (found)
      frame = requestAnimationFrame(() => {
        frame = 0;
        changed();
      });
  });
  observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ["data-timeline-row-id"] });
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}
