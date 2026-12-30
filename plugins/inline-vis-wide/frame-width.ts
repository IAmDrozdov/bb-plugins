// Drag either edge of a chat document to set its width: it grows from the middle, and every document takes the same width.
// Same file in reply-forms/lib and inline-vis-wide.
import "./frame-width.css";

const KEY = "bb-chat-document-width";
const GLIDE_MS = 350;
/** Kept for "the whole chat": wider than any window, and the stylesheet cuts it to the room there is. */
export const WHOLE = 99_999;
/** At the edge of the screen the pointer cannot go further, so the last 16px a side are taken for the whole chat. */
const SNAP = 32;
/** A click whose pointer shakes is not a drag. */
const SLACK = 3;

type Side = "left" | "right";

/** Both edges move, so the pointer's way counts twice; a document that cannot grow to the left moves one edge. */
export function draggedWidth(start: number, moved: number, side: Side, oneSided: boolean): number {
  return Math.max(0, Math.round(start + (side === "right" ? moved : -moved) * (oneSided ? 1 : 2)));
}

/** Near the limit a drag outward asks for the whole chat, in other windows too. */
export function snapped(width: number, start: number, limit: number): number {
  return width > start && width >= limit - SNAP ? WHOLE : width;
}

/** The kept width in pixels, or null for the width bb gives. */
function keptWidth(): number | null {
  try {
    const width = Number(localStorage.getItem(KEY));
    return Number.isFinite(width) && width > 0 ? width : null;
  } catch {
    return null;
  }
}

function show(block: HTMLElement, width: number | null) {
  if (width === null) block.style.removeProperty("--frame-width");
  else block.style.setProperty("--frame-width", `${width}px`);
  block.toggleAttribute("data-frame-width", width !== null);
}

/** Keeps the width and gives it to every document on the page, whichever plugin put the grips there. */
function keep(width: number | null) {
  try {
    if (width === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(width));
  } catch {
    // Without storage the width lasts until the page reloads.
  }
  const blocks = new Set(Array.from(document.querySelectorAll("[data-frame-grip]"), (grip) => grip.closest<HTMLElement>("[data-wide-block]")));
  for (const block of blocks) {
    if (!block) continue;
    block.setAttribute("data-frame-gliding", "");
    show(block, width);
    setTimeout(() => block.removeAttribute("data-frame-gliding"), GLIDE_MS + 50);
  }
}

/** Adds a grip to both edges of a document inside bb's wide block. The result takes them and the width away. */
export function addWidthGrips(frame: HTMLElement, label: string): () => void {
  const block = frame.closest<HTMLElement>("[data-wide-block]");
  if (!block || frame.querySelector(":scope > [data-frame-grip]")) return () => undefined;
  // In some lists bb pins the left edge of a wide block to the text.
  const oneSided = () => getComputedStyle(block).getPropertyValue("--md-wide-block-start-offset").trim() !== "";

  const limit = () => Number.parseFloat(getComputedStyle(block).getPropertyValue("--frame-limit"));

  function createGrip(side: Side): HTMLElement {
    const grip = document.createElement("div");
    grip.setAttribute("data-frame-grip", side);
    grip.setAttribute("aria-hidden", "true");
    grip.title = label;
    grip.append(document.createElement("span"));
    let drag: { x: number; width: number; asked: number; limit: number; oneSided: boolean; moved: boolean } | null = null;

    grip.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      // A glide still running would lag behind the pointer.
      block!.removeAttribute("data-frame-gliding");
      grip.setPointerCapture(event.pointerId);
      const width = block!.getBoundingClientRect().width;
      drag = { x: event.clientX, width, asked: width, limit: limit(), oneSided: oneSided(), moved: false };
      frame.setAttribute("data-frame-dragging", "");
    });
    grip.addEventListener("pointermove", (event) => {
      if (!drag || (!drag.moved && Math.abs(event.clientX - drag.x) < SLACK)) return;
      drag.moved = true;
      drag.asked = snapped(draggedWidth(drag.width, event.clientX - drag.x, side, drag.oneSided), drag.width, drag.limit);
      show(block!, drag.asked);
    });
    grip.addEventListener("pointerup", () => {
      // The pointer may be inside the text column: keep the width on screen.
      if (drag?.moved) keep(drag.asked === WHOLE ? WHOLE : Math.round(block!.getBoundingClientRect().width));
      drag = null;
    });
    grip.addEventListener("lostpointercapture", () => {
      if (drag?.moved) show(block!, keptWidth());
      drag = null;
      frame.removeAttribute("data-frame-dragging");
    });
    grip.addEventListener("dblclick", () => keep(null));
    return grip;
  }

  const left = createGrip("left");
  const right = createGrip("right");
  /** No grip where a drag would change nothing. */
  function offer() {
    const column = frame.closest("[data-markdown-preview]");
    right.hidden = column !== null && limit() - column.clientWidth < 40;
    left.hidden = right.hidden || oneSided();
  }
  frame.addEventListener("pointerenter", offer);
  frame.append(left, right);
  // In the chat itself the room is the whole pane. A nested list has bb's own measure, which bb does not renew when the window grows.
  const inChat = block.closest<HTMLElement>("[data-timeline-row-list]")?.dataset.timelineRowList === "top-level";
  block.setAttribute("data-frame-room", inChat && !oneSided() ? "chat" : "list");
  show(block, keptWidth());
  return () => {
    frame.removeEventListener("pointerenter", offer);
    left.remove();
    right.remove();
    show(block, null);
    block.removeAttribute("data-frame-room");
  };
}
