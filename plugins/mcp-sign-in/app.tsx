// Puts a sign-in button beside bb's "MCP server … needs you to sign in" rows. See README.md.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  definePluginApp,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract, WaitingServer } from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { usePortalScopeProps } from "@/lib/portal-scope";

interface WarningRow {
  element: HTMLElement;
  threadId: string;
  seq: number;
}

/** bb's id of a warning row is `<threadId>:op:warning:<event sequence>`. */
function readWarningRows(): WarningRow[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      '[data-timeline-row-id*=":op:warning:"]',
    ),
  ].flatMap((element) => {
    const match = /^(.+):op:warning:(\d+)$/.exec(
      element.dataset.timelineRowId ?? "",
    );
    return match === null
      ? []
      : [{ element, threadId: match[1]!, seq: Number(match[2]) }];
  });
}

/** The warning rows on screen; bb adds and removes them as the timeline scrolls. */
function useWarningRows(): WarningRow[] {
  const [rows, setRows] = useState<WarningRow[]>([]);
  useEffect(() => {
    let frame = 0;
    const sync = () => {
      frame = 0;
      const next = readWarningRows();
      setRows((previous) =>
        next.length === previous.length &&
        next.every(
          ({ element, threadId, seq }, index) =>
            element === previous[index]!.element &&
            threadId === previous[index]!.threadId &&
            seq === previous[index]!.seq,
        )
          ? previous
          : next,
      );
    };
    // The host can replace an entire panel. Detect that as well as row changes,
    // without re-reading every row when an unrelated panel updates.
    const scope = '[data-timeline-row-id*=":op:warning:"]';
    const containsRow = (node: Node) =>
      node instanceof HTMLElement && (node.matches(scope) || (!!node.firstElementChild && !!node.querySelector(scope)));
    const observer = new MutationObserver((changes) => {
      if (frame !== 0) return;
      for (const change of changes) {
        if (change.target instanceof SVGElement) continue;
        if (change.type === "attributes") { frame = requestAnimationFrame(sync); break; }
        if (Array.from(change.addedNodes).some(containsRow) || Array.from(change.removedNodes).some(containsRow)) {
          frame = requestAnimationFrame(sync);
          break;
        }
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-timeline-row-id"],
    });
    sync();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return rows;
}

/** Renders children right after the row's title, on the same line. */
function BesideTitle({
  element,
  children,
}: {
  element: HTMLElement;
  children: ReactNode;
}) {
  const scope = usePortalScopeProps();
  const [container, setContainer] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const added = document.createElement("span");
    added.style.maxWidth = "100%";
    added.style.minWidth = "0";
    // The title is itself a button, so ours goes after it, not inside.
    const title = element.querySelector<HTMLElement>("button[aria-expanded]");
    const line = title?.parentElement ?? null;
    const previousWrap = line?.style.flexWrap ?? "";
    if (title !== null && line !== null) {
      Object.assign(line.style, { display: "flex", alignItems: "center", flexWrap: "wrap" });
      Object.assign(title.style, { width: "auto", minWidth: "0" });
      title.after(added);
    } else element.append(added);
    setContainer(added);
    return () => {
      added.remove();
      if (line) line.style.flexWrap = previousWrap;
      for (const name of ["display", "align-items"])
        line?.style.removeProperty(name);
      for (const name of ["width", "min-width"])
        title?.style.removeProperty(name);
    };
  }, [element]);
  return container === null
    ? null
    : createPortal(
        <span {...scope} className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs pointer-coarse:text-sm">
          {children}
        </span>,
        container,
      );
}

function ThreadSignIns({
  threadId,
  rows,
}: {
  threadId: string;
  rows: WarningRow[];
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [servers, setServers] = useState<WaitingServer[]>([]);
  const pending = useRef(false);
  const dirty = useRef(false);
  const refetch = useCallback(async () => {
    if (pending.current) {
      dirty.current = true;
      return;
    }
    pending.current = true;
    try {
      do {
        dirty.current = false;
        try {
          const result = await rpc.call("list", { threadId });
          if (!dirty.current) setServers(result.servers);
        } catch (error) {
          console.error("mcp-sign-in: list failed", error);
        }
      } while (dirty.current);
    } finally {
      pending.current = false;
    }
  }, [rpc, threadId]);
  const seqs = rows.map((row) => row.seq).join();
  useEffect(() => { void refetch(); }, [refetch, seqs]);
  useRealtime("changed", refetch);
  useRealtime("signed-in", (payload) => {
    const { server } = payload as { server: string };
    if (servers.some((entry) => entry.server === server))
      toast.success(`Signed in to ${server}`, {
        id: `mcp-sign-in:${server}`,
        description: "Its tools are available from your next message.",
      });
  });
  const run = (method: "signIn" | "cancel", server: string) => {
    rpc.call(method, { threadId, server }).catch((error: unknown) => {
      toast.error(error instanceof Error ? error.message : String(error));
    });
  };

  return rows.map(({ element, seq }, index) => {
    const entry = servers.find((candidate) => candidate.seqs.includes(seq));
    if (entry === undefined) return null;
    const { server, signingIn, url, error } = entry;
    return (
      <BesideTitle key={`${seq}:${index}`} element={element}>
        {signingIn ? (
          <>
            <Icon
              name="Spinner"
              className="size-3 animate-spin motion-reduce:animate-none text-muted-foreground"
            />
            {url === null ? (
              <span className="text-muted-foreground">Opening browser…</span>
            ) : (
              <a
                aria-label="Finish in your browser"
                href={url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center pointer-coarse:min-h-11 text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                Waiting for browser sign-in <Icon name="ArrowUpRight" aria-hidden className="size-3" />
              </a>
            )}
            <Button
              variant="outline"
              size="sm"
              className="h-5 rounded px-2 pointer-coarse:h-11 pointer-coarse:px-3"
              onClick={() => run("cancel", server)}
            >
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 shrink-0 gap-1 rounded-md px-1.5 font-medium text-file-accent pointer-coarse:h-11 pointer-coarse:px-3"
              aria-label={`${error === null ? "Sign in" : "Try again to sign in"} to ${server}`}
              onClick={() => run("signIn", server)}
            >
              {error === null ? "Sign in with browser" : "Try again"}
              <Icon name="ArrowUpRight" aria-hidden className="size-3.5" />
            </Button>
            {error === null ? null : (
              <span
                role="alert"
                title={error}
                className="max-w-80 text-destructive max-md:max-w-full max-md:[overflow-wrap:anywhere] md:truncate"
              >
                {error}
              </span>
            )}
          </>
        )}
      </BesideTitle>
    );
  });
}

function SignInButtons() {
  const rows = useWarningRows();
  const threadIds = [...new Set(rows.map((row) => row.threadId))];
  return threadIds.map((threadId) => (
    <ThreadSignIns
      key={threadId}
      threadId={threadId}
      rows={rows.filter((row) => row.threadId === threadId)}
    />
  ));
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "sign-in-buttons",
    component: SignInButtons,
  });
});
