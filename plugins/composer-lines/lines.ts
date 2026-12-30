// The message field takes one line and grows with the text. bb keeps it at 68 to 103 px in a chat and at 80 px on the
// New thread screen, where a line needs 38.

/** bb's own markup, all of it here: the composer, the part of it that scrolls, the text in it, the lower end of a chat. */
const BOX = "[data-promptbox]";
const SCROLL = "[data-promptbox-editor-scroll]";
const CONTENT = "[data-promptbox-editor-content]";
const TEXT = ".ProseMirror";
const CHAT_FOOTER = "[data-scroll-footer]";
/** bb's one-line form of the composer. */
const COMPACT = "data-promptbox-compact";
/** Set by this plugin on the scrolling part while its height moves: "clip", or "spill" when the text may hang out. */
const MOTION = "data-composer-lines";

const TIMING = { duration: 350, easing: "cubic-bezier(0.32, 0.72, 0, 1)" };

const FIELD = `${BOX}:not([${COMPACT}]) ${SCROLL}`;

/** The most a field can take stays bb's. The placeholder keeps to its line: it wrapped into the room that is gone now. */
export const CSS = `
${FIELD} { min-height: 28px !important; }
${FIELD} > ${CONTENT} { position: relative; }
${FIELD} ${TEXT} p.is-editor-empty:first-child::before { position: absolute; inset-inline: 0; height: auto; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
${SCROLL}[${MOTION}] { overflow: hidden; }
${SCROLL}[${MOTION}=spill] { overflow: visible; }
${SCROLL}[${MOTION}] > ${CONTENT} { height: auto; min-height: 0; }
`;

/**
 * How to show a change of height with the text in its final place from the first frame, so the caret never waits for the
 * edge. `edgeMoves`: how far the upper edge travels; all of `to - from` in a chat, where the lower one stands still.
 */
export function plan(change: { from: number; to: number; edgeMoves: number; fits: boolean }) {
  const { from, to, edgeMoves, fits } = change;
  return {
    top: [`${-edgeMoves}px`, "0px"],
    // The last line of a field that grows down hangs over the buttons for a moment, as they make room for it.
    motion: fits && to > from && Math.abs(edgeMoves) < 1 ? "spill" : "clip",
  };
}

/** Moves the height of one field after its text. The result stops it. */
function follow(box: HTMLElement, scroll: HTMLElement, text: Element, onGone: () => void): () => void {
  const heightOf = (element: Element) => element.getBoundingClientRect().height;
  let height = heightOf(scroll);
  let textHeight = heightOf(text);
  let motions: Animation[] = [];
  const settle = () => {
    for (const motion of motions) motion.cancel();
    motions = [];
    scroll.removeAttribute(MOTION);
  };
  const onText = () => {
    const next = heightOf(text);
    if (Math.abs(next - textHeight) < 1) return;
    textHeight = next;
    const from = motions.length === 0 ? height : heightOf(scroll);
    settle();
    const to = (height = heightOf(scroll));
    // bb folds and unfolds the composer by an animation of its own.
    if (Math.abs(to - from) < 1 || box.hasAttribute(COMPACT) || box.style.height !== "") return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const fits = scroll.scrollHeight <= Math.ceil(to);
    const top = box.getBoundingClientRect().top;
    const edge = scroll.animate({ height: [`${from}px`, `${to}px`] }, TIMING);
    // bb settles a chat after a change of its composer, so the edge there is known, not measured.
    const edgeMoves = box.closest(CHAT_FOOTER) !== null ? to - from : box.getBoundingClientRect().top - top;
    const { top: shift, motion } = plan({ from, to, edgeMoves, fits });
    motions = [edge];
    const content = scroll.querySelector(CONTENT);
    if (content !== null) motions.push(content.animate({ top: shift }, TIMING));
    scroll.setAttribute(MOTION, motion);
    edge.onfinish = () => {
      settle();
      height = heightOf(scroll);
    };
  };
  // Runs before the page is laid out for the next frame. A ResizeObserver is too late: bb's own ones have already
  // scrolled the chat for the full height by then, and it jumps for one frame.
  const edits = new MutationObserver(onText);
  edits.observe(text, { childList: true, characterData: true, subtree: true });
  // bb may fold the composer halfway: right after sending on a phone.
  const folds = new MutationObserver(settle);
  folds.observe(box, { attributes: true, attributeFilter: [COMPACT] });
  // Another width or bb's one-line form: nothing to move, only the new height to remember.
  const sizes = new ResizeObserver(() => {
    if (!scroll.isConnected) return onGone();
    if (motions.length > 0) return;
    height = heightOf(scroll);
    textHeight = heightOf(text);
  });
  sizes.observe(text);
  sizes.observe(scroll);
  return () => {
    edits.disconnect();
    folds.disconnect();
    sizes.disconnect();
    settle();
  };
}

/** Follows every field that is on the page now or is touched later. The result stops it. */
export function watchFields(): () => void {
  const fields = new Map<Element, () => void>();
  const drop = (scroll: Element) => {
    fields.get(scroll)?.();
    fields.delete(scroll);
  };
  const watch = (box: HTMLElement) => {
    const scroll = box.querySelector<HTMLElement>(SCROLL);
    const text = scroll?.querySelector(TEXT);
    if (!scroll || !text || fields.has(scroll)) return;
    fields.set(scroll, follow(box, scroll, text, () => drop(scroll)));
  };
  // A press counts too: on a phone the voice button puts text into a field that never had the focus.
  const onTouch = (event: Event) => {
    const box = event.target instanceof Element ? event.target.closest<HTMLElement>(BOX) : null;
    if (box !== null) watch(box);
  };
  for (const box of document.querySelectorAll<HTMLElement>(BOX)) watch(box);
  document.addEventListener("focusin", onTouch);
  document.addEventListener("pointerdown", onTouch, true);
  return () => {
    document.removeEventListener("focusin", onTouch);
    document.removeEventListener("pointerdown", onTouch, true);
    for (const scroll of [...fields.keys()]) drop(scroll);
  };
}
