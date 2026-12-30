// The videos of a framed page: their files behind a sign-in, the list of TVs and the remote. The page's side is lib/media-frame.ts.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { CastMenu, CastRemote, useCast, type CastRequest } from "@/components/cast";
import { BRIDGE } from "@/lib/bridge";
import { boxInWindow, timeNow, type Box } from "@/lib/cast/view";
import type { Strings } from "@/lib/strings";

/** A video copied into the page whole takes this much memory at most. */
const MAX_COPY = 300 * 1024 * 1024;
/** How long the page may take to name its video after a click in the menu. */
const ANSWER_MS = 1000;

const isLoopback = (host: string) => /^(localhost|127(\.\d+){3}|\[::1\])$/.test(host);

/** The addresses of the videos and posters written in the page. */
function shownMedia(html: string): Set<string> {
  const page = new DOMParser().parseFromString(html, "text/html");
  const names = Array.from(page.querySelectorAll("video, video source")).flatMap((element) => [element.getAttribute("src"), element.getAttribute("poster")]);
  return new Set(names.filter((name) => name !== null));
}

type Options = {
  frame: RefObject<HTMLIFrameElement | null>;
  /** The page for the server: a report's path, or the address bb serves the page at. */
  page: string | null;
  html: string | null;
  /** Null for a file the page may not have. */
  fileUrl: (page: string, src: string) => string | null;
  side: "left" | "right";
  t: Strings;
};

export type PageVideos = {
  /** The page said it has videos that can go to the TV. */
  found: boolean;
  /** Asks for a TV for the page's current video, with the list beside this box. */
  pick: (box: Box) => void;
  remote: ReactNode;
  menu: ReactNode;
};

export function usePageVideos({ frame, page, html, fileUrl, side, t }: Options): PageVideos {
  const [found, setFound] = useState(false);
  const [request, setRequest] = useState<CastRequest | null>(null);
  const cast = useCast(page, found);
  const onTv = cast.seen;
  const asked = useRef<{ box: Box; until: number } | null>(null);
  const closeMenu = useCallback(() => setRequest(null), []);
  const tell = useCallback(
    (message: object) => frame.current?.contentWindow?.postMessage({ source: BRIDGE, ...message }, "*"),
    [frame],
  );
  const pick = useCallback(
    (box: Box) => {
      asked.current = { box, until: Date.now() + ANSWER_MS };
      tell({ type: "pick" });
    },
    [tell],
  );

  // Behind a sign-in the page gets its files only through here: a sandboxed page has no cookies. The copy is readable to the
  // page's scripts, so it holds only what the page itself shows, each file once, and never on a bb without a sign-in.
  const copies = useRef({ given: new Set<string>(), loading: new Set<string>(), stop: new AbortController() });
  useEffect(() => {
    const stop = new AbortController();
    copies.current = { given: new Set(), loading: new Set(), stop };
    return () => stop.abort();
  }, [page, html]);
  const copyMedia = useCallback(
    async (src: string) => {
      const target = frame.current?.contentWindow;
      if (page === null || html === null || !target || isLoopback(window.location.hostname)) return;
      const { given, loading, stop } = copies.current;
      if (given.has(src) || loading.has(src) || !shownMedia(html).has(src)) return;
      const url = fileUrl(page, src);
      loading.add(src);
      const answer = url === null ? null : await fetch(url, { signal: stop.signal }).catch(() => null);
      const length = answer?.headers.get("content-length") ?? null;
      const isMedia = /^(?:video|image)\//.test(answer?.headers.get("content-type") ?? "");
      const fits = answer?.ok === true && isMedia && length !== null && Number(length) <= MAX_COPY;
      if (!fits) void answer?.body?.cancel().catch(() => undefined);
      const blob = fits ? await answer.blob().catch(() => null) : null;
      loading.delete(src);
      // The frame shows another page by now.
      if (stop.signal.aborted) return;
      given.add(src);
      target.postMessage({ source: BRIDGE, type: "media", src, blob }, "*");
    },
    [frame, page, html, fileUrl],
  );

  // The page's own player pauses while the TV shows its video, and goes on from the TV's place.
  const lastOnTv = useRef(onTv);
  const tellPlace = useCallback(
    (now: typeof onTv, last: typeof onTv) => {
      const src = now === null || now.state.phase === "failed" ? null : now.state.src;
      tell({ type: "cast", src, time: last === null ? undefined : timeNow(last.state, Date.now() - last.at) });
    },
    [tell],
  );
  useEffect(() => {
    const last = lastOnTv.current;
    lastOnTv.current = onTv;
    if (onTv !== null || last !== null) tellPlace(onTv, last);
  }, [onTv, tellPlace]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (frame.current === null || event.source !== frame.current.contentWindow) return;
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const message = data as { source?: unknown; type?: unknown; src?: unknown; time?: unknown; rect?: unknown };
      if (message.source !== BRIDGE) return;
      if (message.type === "videos") {
        setFound(true);
        // The page was loaded anew and has no copies yet.
        copies.current.given = new Set();
        // Without this answer the page shows no buttons: a saved copy has nobody to answer them.
        tell({ type: "host" });
        if (lastOnTv.current !== null) tellPlace(lastOnTv.current, null);
      }
      if (typeof message.src !== "string") return;
      if (message.type === "media") void copyMedia(message.src);
      if (message.type === "cast") {
        // The page is untrusted: the list opens only after the reader's own click, inside it or in its menu.
        const fromMenu = asked.current !== null && Date.now() <= asked.current.until ? asked.current.box : null;
        asked.current = null;
        if (fromMenu === null && !(navigator.userActivation?.isActive === true && document.activeElement === frame.current)) return;
        const box = fromMenu ?? boxInWindow(message.rect, frame.current.getBoundingClientRect());
        const time = typeof message.time === "number" && message.time > 0 ? message.time : 0;
        if (box !== null) setRequest({ src: message.src, time, box, side: fromMenu === null ? side : "right" });
      }
    };
    window.addEventListener("message", onMessage);
    // Another page may have no videos. One that was here before this plugin's reload has already said what it has.
    setFound(false);
    tell({ type: "hello" });
    return () => window.removeEventListener("message", onMessage);
  }, [frame, side, copyMedia, tell, tellPlace]);

  return {
    found,
    pick,
    remote: onTv === null ? null : <CastRemote seen={onTv} t={t} control={cast.control} />,
    menu:
      request === null ? null : (
        <CastMenu key={`${request.src}:${request.box.top}`} request={request} t={t} onPick={(device) => cast.start(device, request)} onClose={closeMenu} />
      ),
  };
}
