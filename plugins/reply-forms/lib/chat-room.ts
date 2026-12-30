// How tall a document can be in the chat and still be seen whole: from the chat's header to the composer.

/** bb's wrapper of the document: its toolbar above (38px), the message's buttons (32px) and the gap to the composer (24px) below. */
const AROUND = 94;
/** What the composer takes at rest, for a page that has none yet. */
const COMPOSER = 203;
const LEAST = 360;

export type Composer = { width: number; height: number };

/** The composer at its lowest: a draft or a notice over it comes and goes, and every deck in the chat would jump with it. Another chat width starts anew. */
export function atRest(last: Composer | null, now: Composer): Composer {
  return last?.width === now.width && last.height < now.height ? last : now;
}

/** The height left for the document itself. */
export function roomBeside(chat: number, composer: number): number {
  return Math.max(LEAST, Math.round(chat - composer - AROUND));
}

/** The part that stays at the bottom of the chat: the composer with everything bb puts over it. */
function composerBlock(viewport: Element): Element | null {
  const box = viewport.parentElement?.querySelector("[data-promptbox]") ?? null;
  for (let node = box; node && node !== viewport; node = node.parentElement) {
    if (getComputedStyle(node).position === "sticky") return node;
  }
  return box;
}

/** Calls `onRoom` at once and on every change of the room around `element`. The result stops it. */
export function watchRoom(element: Element, onRoom: (room: number) => void): () => void {
  const viewport = element.closest("[data-page-scroll-viewport]") ?? document.documentElement;
  const composer = composerBlock(viewport);
  let rest: Composer | null = null;
  function read() {
    const chat = viewport.getBoundingClientRect();
    if (chat.height === 0) return;
    const height = composer?.isConnected ? chat.bottom - composer.getBoundingClientRect().top : COMPOSER;
    rest = atRest(rest, { width: chat.width, height });
    onRoom(roomBeside(chat.height, rest.height));
  }
  read();
  const observer = new ResizeObserver(read);
  observer.observe(viewport);
  if (composer) observer.observe(composer);
  return () => observer.disconnect();
}
