// Finds what bb itself shows with a video, inline and in the side column: framed pages, which get the script of media-frame.ts, and video files.
import { BRIDGE } from "./bridge.ts";
import { hasMediaScript, hasVideo, withBase, withMediaScript } from "./media-frame.ts";
import { pagePlace } from "./page-address.ts";

const INLINE = "[data-inline-vis-frame]";
const FRAME = `${INLINE} iframe, iframe[sandbox][src^="/api/v1/"]`;
const VIDEO = 'video[src^="/api/v1/"]';
/** bb shows pages up to this size. */
const MAX_PAGE = 5 * 1024 * 1024;
/** How long after a load the page with the script may take to say it is there, and how often it is set again. */
const SPEAK_MS = 250;
const SET_AGAIN = 3;

type Shown = {
  id: number;
  /** Where bb serves the page or the video. */
  address: string;
  /** Lies over the upper edge of the frame or the video and takes no room. */
  place: HTMLElement;
};
/** `toolbar` is the row with bb's own controls, for an inline page. */
export type PagePreview = Shown & { frame: HTMLIFrameElement; html: string; toolbar: Element | null };
export type FilePreview = Shown & { video: HTMLVideoElement };
export type Preview = PagePreview | FilePreview;

const toolbarOf = (frame: Element) => frame.closest(INLINE)?.querySelector(":scope > div") ?? null;

/** bb's own link to an inline page names its file, elsewhere the address shown does. A page written in the message has none. */
function addressOf(element: Element): string | null {
  const inline = element.closest(INLINE);
  const link = inline === null ? element.getAttribute("src") : inline.querySelector(':scope > div a[href^="/api/v1/"]')?.getAttribute("href");
  const address = link?.replace(/[?#].*$/s, "") ?? "";
  return pagePlace(address) === null ? null : address;
}

/** Calls `changed` with every page that has videos and every video file on screen. Returns what stops it. */
export function watchPreviews(label: string, changed: (previews: readonly Preview[]) => void): () => void {
  const previews = new Map<Element, Preview>();
  /** Frames of the side column whose address gave way to a page with the script, or was read and has no video. */
  const read = new WeakMap<HTMLIFrameElement, string>();
  /** Frames of the side column that show our copy of the page instead of their address. */
  const filled = new Set<HTMLIFrameElement>();
  /** What stops the wait for a page just set. */
  const waits = new Map<Element, () => void>();
  let nextId = 0;
  let nextPage = 0;
  let stopped = false;

  const report = () => changed([...previews.values()]);
  /** The frame shows its own address again. */
  function empty(frame: HTMLIFrameElement) {
    waits.get(frame)?.();
    if (filled.delete(frame)) frame.removeAttribute("srcdoc");
  }
  /** The element is gone or shows something else now. */
  function forget(element: Element) {
    if (element instanceof HTMLIFrameElement) {
      read.delete(element);
      empty(element);
    }
    drop(element);
  }
  /** Puts the page with the script into the frame. Chrome drops it when the page before it arrives at the same moment. */
  function fill(frame: HTMLIFrameElement, html: string) {
    waits.get(frame)?.();
    const id = ++nextPage;
    const page = withMediaScript(html, { report: null, cast: label, side: "left", id });
    let left = SET_AGAIN;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onLoad = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (left === 0) return stop();
        left -= 1;
        frame.srcdoc = page;
      }, SPEAK_MS);
    };
    const onMessage = ({ source, data }: MessageEvent) => {
      if (source === frame.contentWindow && data?.source === BRIDGE && data.page === id) stop();
    };
    const stop = () => {
      clearTimeout(timer);
      frame.removeEventListener("load", onLoad);
      window.removeEventListener("message", onMessage);
      waits.delete(frame);
    };
    waits.set(frame, stop);
    frame.addEventListener("load", onLoad);
    window.addEventListener("message", onMessage);
    frame.srcdoc = page;
  }
  function drop(element: Element) {
    waits.get(element)?.();
    const preview = previews.get(element);
    if (preview === undefined) return;
    preview.place.remove();
    previews.delete(element);
    report();
  }
  /** The id and the place stay while the element stays: a new page in it is no new preview. */
  function placeFor(element: Element): Pick<Shown, "id" | "place"> {
    const known = previews.get(element);
    if (known !== undefined) return { id: known.id, place: known.place };
    const place = document.createElement("span");
    place.setAttribute("data-cast-place", "");
    element.before(place);
    return { id: ++nextId, place };
  }
  function keep(frame: HTMLIFrameElement, address: string, html: string) {
    const known = previews.get(frame);
    if (known !== undefined && "html" in known && known.address === address && known.html === html) return;
    previews.set(frame, { ...placeFor(frame), frame, address, html, toolbar: toolbarOf(frame) });
    report();
  }

  function lookInline(frame: HTMLIFrameElement, address: string) {
    const html = frame.srcdoc;
    if (!hasVideo(html)) return drop(frame);
    // This plugin's own change of the page.
    if (hasMediaScript(html) && previews.has(frame)) return;
    // The frame has just got this page and has not drawn it yet. bb sets it again only when the page changes.
    if (!hasMediaScript(html)) fill(frame, html);
    keep(frame, address, html);
  }

  async function lookAside(frame: HTMLIFrameElement, address: string) {
    const src = frame.getAttribute("src")!;
    if (read.get(frame) === src) return;
    read.set(frame, src);
    // The frame was reused for another file: neither the page before it nor its button may stay.
    empty(frame);
    if (previews.get(frame)?.address !== address) drop(frame);
    const answer = await fetch(src).catch(() => null);
    const isPage = answer?.ok === true && /^text\/html\b/.test(answer.headers.get("content-type") ?? "") && Number(answer.headers.get("content-length") ?? 0) <= MAX_PAGE;
    if (!isPage) void answer?.body?.cancel();
    const html = isPage ? await answer.text().catch(() => "") : "";
    if (stopped || !frame.isConnected || frame.getAttribute("src") !== src) return;
    if (!hasVideo(html)) return drop(frame);
    filled.add(frame);
    fill(frame, withBase(html, new URL(src, location.href).href));
    keep(frame, address, html);
  }

  function look(element: Element) {
    if (!element.isConnected || !element.matches(`${FRAME}, ${VIDEO}`)) return forget(element);
    const address = addressOf(element);
    if (address === null) return forget(element);
    if (element instanceof HTMLVideoElement) {
      if (previews.get(element)?.address === address) return;
      previews.set(element, { ...placeFor(element), video: element, address });
      report();
    } else if (element instanceof HTMLIFrameElement) {
      if (element.closest(INLINE) !== null) lookInline(element, address);
      else void lookAside(element, address);
    }
  }

  const observer = new MutationObserver((records) => {
    const touched = new Set<Element>();
    for (const { type, target, addedNodes } of records) {
      if (type === "attributes") {
        if (target instanceof HTMLIFrameElement || target instanceof HTMLVideoElement) touched.add(target);
        continue;
      }
      for (const node of Array.from(addedNodes)) {
        if (node instanceof HTMLIFrameElement || node instanceof HTMLVideoElement) touched.add(node);
        else if (node instanceof Element && node.firstElementChild !== null) node.querySelectorAll("iframe, video").forEach((element) => touched.add(element));
      }
    }
    for (const element of previews.keys()) if (!element.isConnected) forget(element);
    touched.forEach(look);
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "srcdoc"] });
  document.querySelectorAll(`${FRAME}, ${VIDEO}`).forEach(look);

  return () => {
    stopped = true;
    observer.disconnect();
    waits.forEach((stop) => stop());
    filled.forEach(empty);
    for (const { place } of previews.values()) place.remove();
    previews.clear();
  };
}
