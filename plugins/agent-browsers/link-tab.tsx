// A link from a chat opens beside it, in the browser where the user is signed in.
import { experimental_useAppPanel, experimental_usePanelTabs, experimental_usePluginId, experimental_useTabVisible, useRpc, useSettings, type JsonValue } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BrowserId } from "./browsers";
import { isSite } from "./links";
import { LiveScreen } from "./live-screen";
import { Screens } from "./screen-page";
import type { Place, rpcContract } from "./server";
import { useStrings } from "./use-strings";

const TAB = { id: "link", context: { kind: "thread" }, availability: "action" } as const;
type Params = Place & { url: string };

export function readParams(value: JsonValue | null | undefined): Params | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { url, tab, browser } = value;
  return typeof url === "string" && typeof tab === "string" && (browser === "work" || browser === "personal") ? { url, tab, browser } : null;
}

/** The link under a plain click in this thread's messages, unless bb opens it better itself. */
export function linkOf(event: MouseEvent, threadId: string): HTMLAnchorElement | null {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.defaultPrevented) return null;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
  const row = link?.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
  return link && row?.startsWith(`${threadId}:`) && isSite(link.href, location.origin) ? link : null;
}

export function LinkCatcher({ threadId }: { threadId: string }) {
  const on = useSettings().values?.openLinks === true;
  const rpc = useRpc<typeof rpcContract>();
  const panel = experimental_useAppPanel();
  const pluginId = experimental_usePluginId();
  const now = useRef({ rpc, panel });
  now.current = { rpc, panel };
  useEffect(() => {
    if (!on) return;
    /** Clicks given back to bb after a failure. */
    let given: HTMLAnchorElement | null = null;
    const opening = new Set<string>();
    const click = (event: MouseEvent) => {
      const link = linkOf(event, threadId);
      if (link === null || link === given) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const url = link.href;
      const { rpc, panel } = now.current;
      const open = panel.getTabs().tabs.find(({ detail }) => detail.kind === "plugin" && detail.pluginId === pluginId && readParams(detail.params)?.url === url);
      if (open !== undefined && panel.selectTab(open.key)) return;
      if (opening.has(url)) return;
      opening.add(url);
      const title = link.textContent?.trim().slice(0, 60) || new URL(url).hostname;
      const giveBack = () => {
        given = link;
        link.click();
        given = null;
      };
      rpc
        .call("openLink", { url, threadId })
        .then(
          (place) => {
            if (panel.openTab({ tab: TAB, params: { url, ...place }, title })) return;
            void rpc.call("closeLink", place).catch(() => undefined);
            giveBack();
          },
          (error: unknown) => {
            console.warn("agent-browsers: the link opens in bb instead", error);
            giveBack();
          },
        )
        .finally(() => opening.delete(url));
    };
    document.addEventListener("click", click, true);
    return () => document.removeEventListener("click", click, true);
  }, [on, threadId, pluginId]);

  // Chrome's tab goes with the tab in bb.
  const { tabs } = experimental_usePanelTabs();
  const shown = useRef<readonly Params[]>([]);
  useEffect(() => {
    const links = tabs.flatMap(({ detail }) => (detail.kind === "plugin" && detail.pluginId === pluginId ? (readParams(detail.params) ?? []) : []));
    for (const { tab, browser } of shown.current) if (!links.some((link) => link.tab === tab)) void now.current.rpc.call("closeLink", { tab, browser }).catch(() => undefined);
    shown.current = links;
  }, [tabs, pluginId]);
  return null;
}

/** The side panel tab: a link from the chat, or both browsers when it is opened from the panel's own list. */
export function SideTab({ threadId, params }: { threadId: string; params: JsonValue | null }) {
  const visible = experimental_useTabVisible();
  const [chosen, setChosen] = useState("");
  const link = readParams(params);
  if (link !== null) return <LinkTab threadId={threadId} link={link} visible={visible} />;
  return visible ? <Screens chosen={chosen} onChoose={setChosen} /> : null;
}

function LinkTab({ threadId, link: given, visible }: { threadId: string; link: Params; visible: boolean }) {
  const t = useStrings();
  const rpc = useRpc<typeof rpcContract>();
  const link = useRef(given).current;
  const [place, setPlace] = useState<Place | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  const go = useCallback(
    (url: string, browser?: BrowserId) => {
      setNote(null);
      const { tab, browser: first } = link;
      rpc.call("openLink", { url, threadId, was: { tab, browser: first }, ...(browser === undefined ? {} : { browser }) }).then(
        (next) => (setPlace(next), setTurn((before) => before + 1)),
        (error: unknown) => setNote(error instanceof Error ? error.message : String(error)),
      );
    },
    [link, rpc, threadId],
  );
  useEffect(() => go(link.url), [link, go]);
  const lost = useCallback(() => undefined, []);
  return (
    <div className="ab-page ab-link">
      {place === null || !visible ? (
        <div className="ab-box">
          <div className="ab-wait">
            {note === null ? (
              <p>{t.opening}</p>
            ) : (
              <button type="button" className="ab-primary" onClick={() => go(link.url)}>
                {t.tryAgain}
              </button>
            )}
          </div>
        </div>
      ) : (
        <LiveScreen
          key={`${place.tab} ${turn}`}
          browser={place.browser}
          asked={place.tab}
          onLost={lost}
          link={{
            onGone: () => go(link.url, place.browser),
            before: null,
            after: (url) => (
              <>
                <span className="ab-segments" role="tablist">
                  {(["personal", "work"] as const).map((id) => (
                    <button key={id} type="button" role="tab" aria-selected={id === place.browser} onClick={() => id !== place.browser && go(url || link.url, id)}>
                      {t.names[id]}
                    </button>
                  ))}
                </span>
                <a className="ab-plain" href={url || link.url} target="_blank" rel="noreferrer" aria-label={t.openOutside} title={t.openOutside}>
                  ↗
                </a>
              </>
            ),
          }}
        />
      )}
      {note === null ? null : <p className="ab-note">{note}</p>}
    </div>
  );
}
