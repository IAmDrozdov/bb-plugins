// Videos bb shows by itself, in `::inline-vis` pages and in the side column: the button for the TV and the remote over them.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CastButton, CastMenu, CastRemote, useCast, type CastRequest } from "@/components/cast";
import { usePageVideos } from "@/components/page-videos";
import { timeNow } from "@/lib/cast/view";
import { addMenuItem } from "@/lib/frame-menu";
import { fileBeside } from "@/lib/page-address";
import { watchPreviews, type FilePreview, type PagePreview, type Preview } from "@/lib/previews";
import { strings } from "@/lib/strings";

export function PreviewVideos() {
  // bb's controls around these pages are in English.
  const t = strings("en");
  const [previews, setPreviews] = useState<readonly Preview[]>([]);
  useEffect(() => watchPreviews(t.castTitle, setPreviews), [t]);
  // bb may reuse an element for another file, which starts anew here.
  return previews.map((preview) => {
    const key = `${preview.id} ${preview.address}`;
    return "video" in preview ? <FileVideo key={key} preview={preview} /> : <PageVideo key={key} preview={preview} />;
  });
}

function PageVideo({ preview: { frame: element, address, html, place, toolbar } }: { preview: PagePreview }) {
  const t = strings("en");
  const frame = useRef<HTMLIFrameElement>(element);
  const { found, pick, remote, menu } = usePageVideos({ frame, page: address, html, fileUrl: fileBeside, side: "left", t });
  useLayoutEffect(() => {
    if (!found || toolbar === null) return;
    const item = addMenuItem(toolbar, {
      id: "cast",
      order: 25,
      icon: "cast",
      label: t.castTitle,
      menuLabel: t.reportActions,
      run: () => pick(toolbar.getBoundingClientRect()),
    });
    return () => item.remove();
  }, [found, pick, toolbar, t]);
  return createPortal(
    <>
      {remote === null ? null : <span data-cast-float="">{remote}</span>}
      {menu}
    </>,
    place,
  );
}

/** A video file opened in the side column plays in bb's own player. */
function FileVideo({ preview: { video, address, place } }: { preview: FilePreview }) {
  const t = strings("en");
  const [request, setRequest] = useState<CastRequest | null>(null);
  const closeMenu = useCallback(() => setRequest(null), []);
  const cast = useCast(address, true);
  const onTv = cast.seen;
  const last = useRef(onTv);
  // bb's player pauses while the TV shows the video, and goes on from the TV's place.
  useEffect(() => {
    const before = last.current;
    last.current = onTv;
    if (onTv !== null && onTv.state.phase !== "failed") {
      if (before === null) video.pause();
    } else if (before !== null && before.state.phase !== "failed") {
      video.currentTime = timeNow(before.state, Date.now() - before.at);
    }
  }, [onTv, video]);
  const src = address.slice(address.lastIndexOf("/") + 1);
  return createPortal(
    <>
      {onTv === null ? (
        <CastButton label={t.castTitle} onClick={(box) => setRequest({ src, time: video.currentTime, box, side: "left" })} />
      ) : (
        <span data-cast-float="">
          <CastRemote seen={onTv} t={t} control={cast.control} />
        </span>
      )}
      {request === null ? null : <CastMenu request={request} t={t} onPick={(device) => cast.start(device, request)} onClose={closeMenu} />}
    </>,
    place,
  );
}
