// `::report{file="…"}`: a local HTML report shown in the reply, in a sandboxed frame.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { experimental_WideBlock as WideBlock, useRpc } from "@get-bb/plugin-sdk/app";
import type { PluginMessageDirectiveProps, PluginRpcResult } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../server";
import { usePageVideos } from "@/components/page-videos";
import { Button } from "@/components/ui/button";
import { BRIDGE } from "@/lib/bridge";
import { openFocusView, type FocusView } from "@/lib/focus-view";
import { watchRoom } from "@/lib/chat-room";
import { addMenuItem, isMenuOpen } from "@/lib/frame-menu";
import { addWidthGrips } from "@/lib/frame-width";
import { mediaUrl, withMediaScript } from "@/lib/media-frame";
import { mobileReport } from "@/lib/mobile-report";
import { strings } from "@/lib/strings";
import "./report-preview.css";

const DEFAULT_HEIGHT = 520;
/** A deck that says less was measured while bb kept its chat hidden: only its margins had a size. */
const LEAST_HEIGHT = 160;
/** The frame's own two borders, taken from the page inside. */
const BORDERS = 2;
const PAGE_URL = "/api/v1/plugins/reply-forms/http/report";

const openPage = (file: string) => window.open(`${PAGE_URL}?file=${encodeURIComponent(file)}`, "_blank", "noopener,noreferrer");

type Report = PluginRpcResult<(typeof rpcContract)["report_read"]>;

/** A page with this tag fits itself to its window. Its `content` says at which height the page needs no shrinking. */
const FIT = '<meta name="fit-height"';

// Runs inside the frame: reports the page height and hands web links to the host to open.
const FRAME_SCRIPT = `(function(){var last,fit=document.querySelector('meta[name="fit-height"]');function size(){var r=document.documentElement;var f=fit?Number(fit.content):0;if(f>0){parent.postMessage({source:"${BRIDGE}",type:"fit",height:f},"*");return;}var v=Math.ceil(r.scrollHeight>r.clientHeight?r.scrollHeight:r.getBoundingClientRect().height);if(v===last)return;last=v;parent.postMessage({source:"${BRIDGE}",type:"height",height:v},"*");}
document.addEventListener("keydown",function(e){if(e.key==="Escape"&&!e.defaultPrevented&&!document.querySelector("dialog[open]"))parent.postMessage({source:"${BRIDGE}",type:"escape"},"*");});
if(window.ResizeObserver){new ResizeObserver(size).observe(document.documentElement);}
if(fit){new MutationObserver(size).observe(fit,{attributes:true});}
window.addEventListener("resize",function(){last=undefined;size();});
document.addEventListener("DOMContentLoaded",size);window.addEventListener("load",size);
document.addEventListener("click",function(e){var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;if(!a)return;var h=a.getAttribute("href")||"";if(h.charAt(0)==="#")return;var u;try{u=new URL(h,document.baseURI);}catch(x){return;}e.preventDefault();if(!/^https?:$/.test(u.protocol))return;parent.postMessage({source:"${BRIDGE}",type:"open",url:u.href},"*");},true);})();`;

/** The report with the frame script added before `</body>`. */
export function withFrameScript(html: string): string {
  const script = `<script>${FRAME_SCRIPT}</script>`;
  const at = html.toLowerCase().lastIndexOf("</body>");
  return at === -1 ? html + script : html.slice(0, at) + script + html.slice(at);
}

function clampHeight(raw: string | undefined): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_HEIGHT;
  return Math.min(2000, Math.max(LEAST_HEIGHT, Math.round(value)));
}

export function ReportDirective({ attributes, source }: PluginMessageDirectiveProps) {
  const t = strings();
  const rpc = useRpc<typeof rpcContract>();
  const file = (attributes.file ?? "").trim();
  const [report, setReport] = useState<Report | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [pageHeight, setPageHeight] = useState<number | null>(null);
  const [fitHeight, setFitHeight] = useState<number | null>(null);
  const [room, setRoom] = useState(DEFAULT_HEIGHT);
  const [seen, setSeen] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const frameId = useId();
  const preview = useRef<HTMLDivElement>(null);
  const loading = useRef<HTMLParagraphElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const toolbar = useRef<HTMLSpanElement>(null);
  const focusView = useRef<FocusView | null>(null);

  const collapse = useCallback(async () => {
    const view = focusView.current;
    if (view === null) return;
    await view.collapse();
    if (focusView.current !== view) return;
    focusView.current = null;
    setExpanded(false);
  }, []);

  useEffect(() => {
    if (file === "") return;
    let live = true;
    rpc.call("report_read", { file }).then(
      (result) => {
        if (!live) return;
        setReport(result);
        setFailure(null);
      },
      (cause: unknown) => {
        if (live) setFailure(cause instanceof Error ? cause.message : String(cause));
      },
    );
    return () => {
      live = false;
    };
  }, [rpc, file, reloads]);

  const place = report?.kind === "html" ? report.path : null;
  const html = report?.kind === "html" ? report.content : null;
  const videos = usePageVideos({ frame, page: place, html, fileUrl: mediaUrl, side: "right", t });

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (frame.current === null || event.source !== frame.current.contentWindow) return;
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const message = data as { source?: unknown; type?: unknown; height?: unknown; url?: unknown };
      if (message.source !== BRIDGE) return;
      if (message.type === "escape") void collapse();
      // In the full-window view the frame fills the window, so its height says nothing about the page.
      if (
        message.type === "height" &&
        !preview.current?.matches(":popover-open") &&
        typeof message.height === "number" &&
        message.height > 0
      ) {
        setPageHeight(Math.ceil(message.height));
      }
      if (message.type === "fit" && typeof message.height === "number" && message.height >= LEAST_HEIGHT) {
        setFitHeight(Math.ceil(message.height));
      }
      // The page is untrusted: a link opens only from the reader's own click inside it.
      const clicked = navigator.userActivation?.isActive === true && document.activeElement === frame.current;
      if (message.type === "open" && typeof message.url === "string" && /^https?:\/\//.test(message.url) && clicked) {
        window.open(message.url, "_blank", "noopener,noreferrer");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [collapse]);

  const srcDoc = useMemo(
    () => (html === null || place === null ? null : withFrameScript(withMediaScript(mobileReport(html), { report: place, cast: t.castTitle }))),
    [html, place, t],
  );

  const shown = html !== null && failure === null;
  const fits = html !== null && html.includes(FIT);
  // The room is known before the frame appears, so a deck opens at its final height.
  useLayoutEffect(() => {
    const element = preview.current ?? loading.current;
    if (element !== null && (fits || html === null)) return watchRoom(element, setRoom);
  }, [html, fits, shown]);
  // bb keeps the chats of closed panes on the page without a layout. A page loaded there would measure itself as empty.
  useEffect(() => {
    if (!shown || seen || preview.current === null) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined && entry.contentRect.width > 0) setSeen(true);
    });
    observer.observe(preview.current);
    return () => observer.disconnect();
  }, [shown, seen]);
  useLayoutEffect(() => {
    if (!shown) setExpanded(false);
    if (!expanded || !shown || preview.current === null) return;
    const view = openFocusView(preview.current);
    focusView.current = view;
    // Focus leaves the composer, which is now out of sight.
    toggle.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || (preview.current !== null && isMenuOpen(preview.current))) return;
      // bb must not act on this Escape too.
      event.preventDefault();
      event.stopPropagation();
      void collapse();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      focusView.current = null;
      view.dispose();
    };
  }, [expanded, shown, collapse]);

  useLayoutEffect(() => {
    if (!shown || toolbar.current === null) return;
    const open = addMenuItem(toolbar.current, {
      id: "browser",
      order: 10,
      icon: "browser",
      label: t.reportOpen,
      menuLabel: t.reportActions,
      run: () => openPage(file),
    });
    const reload = addMenuItem(toolbar.current, {
      id: "reload",
      order: 30,
      icon: "reload",
      label: t.reportReload,
      menuLabel: t.reportActions,
      run: () => setReloads((value) => value + 1),
    });
    return () => {
      open.remove();
      reload.remove();
    };
  }, [shown, file, t]);

  const { found, pick } = videos;
  useLayoutEffect(() => {
    if (!shown || !found || toolbar.current === null) return;
    const row = toolbar.current;
    const item = addMenuItem(row, {
      id: "cast",
      order: 25,
      icon: "cast",
      label: t.castTitle,
      menuLabel: t.reportActions,
      run: () => pick(row.getBoundingClientRect()),
    });
    return () => item.remove();
  }, [shown, found, pick, t]);

  useLayoutEffect(() => {
    if (shown && preview.current !== null) return addWidthGrips(preview.current, t.reportWidth);
  }, [shown, t]);

  const note = (text: string, extra?: readonly string[], inBrowser = false) => (
    <div className="my-3 [overflow-wrap:anywhere] rounded-lg border border-border bg-card p-3 text-sm text-card-foreground">
      <p className="text-destructive">{text}</p>
      {extra === undefined || extra.length === 0 ? null : (
        <p className="mt-1 text-xs text-muted-foreground">
          {t.reportAllowed} {extra.join(", ")}
        </p>
      )}
      <code className="mt-2 block break-all font-mono text-xs text-muted-foreground">{source}</code>
      {inBrowser ? (
        <Button type="button" size="sm" variant="outline" className="mt-3 pointer-coarse:h-10" onClick={() => openPage(file)}>
          {t.reportOpen}
        </Button>
      ) : null}
    </div>
  );

  if (file === "") return note(t.reportNoFile);
  if (failure !== null) return note(failure);
  if (report === null) return <p ref={loading} className="my-3 text-sm text-muted-foreground">{t.reportLoading}</p>;
  if (report.kind === "error") {
    return note(t.reportErrors[report.code], report.code === "not-allowed" ? report.roots : undefined, report.code === "too-large");
  }

  const collapsed = clampHeight(attributes.height);
  const height = fits ? Math.min((fitHeight ?? room) + BORDERS, room) : Math.min(pageHeight ?? collapsed, collapsed);

  return (
    <WideBlock fit="fill" className="my-3">
      <div ref={preview} data-report-frame="">
        <div className="mb-1.5 flex items-center justify-between gap-3">
          <div data-report-name="">
            <span
              data-away={videos.remote === null ? undefined : ""}
              className="truncate font-mono text-xs text-muted-foreground"
              title={report.path}
            >
              {report.name}
            </span>
            {videos.remote}
          </div>
          <span ref={toolbar} data-report-toolbar="" className="relative flex shrink-0 items-center gap-1">
            <Button
              ref={toggle}
              type="button"
              size="sm"
              variant="ghost"
              aria-expanded={expanded}
              aria-controls={frameId}
              onClick={() => (expanded ? void collapse() : setExpanded(true))}
            >
              {expanded ? t.reportCollapse : t.reportExpand}
            </Button>
          </span>
        </div>
        {seen ? (
          <iframe
            id={frameId}
            ref={frame}
            key={report.sha256}
            title={report.name}
            srcDoc={srcDoc ?? ""}
            sandbox="allow-scripts allow-forms"
            data-report-fits={fits ? "" : undefined}
            className="block w-full rounded-lg border border-border bg-white"
            style={{ height }}
          />
        ) : (
          <div className="rounded-lg border border-border bg-white" style={{ height }} />
        )}
        {videos.menu}
      </div>
    </WideBlock>
  );
}
