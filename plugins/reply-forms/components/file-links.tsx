// File names in this thread's messages open in its side column.
import { useEffect, useRef } from "react";
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import type { ExperimentalThreadHeaderRowProps } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract } from "../server";
import { linkFiles, paneOf } from "@/lib/file-links";
import { strings } from "@/lib/strings";
import "./file-links.css";

/** The panel of a thread that has just opened accepts nothing for a few frames. */
const READY_MS = 1000;
const RETRY_MS = 50;

/** Draws nothing: it stands in the thread's pane, so the file opens beside that thread. */
export function FileLinks({ threadId }: ExperimentalThreadHeaderRowProps) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const now = useRef(navigate);
  useEffect(() => {
    now.current = navigate;
  });
  const marker = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let stop: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      const pane = marker.current === null ? null : paneOf(marker.current);
      if (pane === null) {
        timer = setTimeout(start, 200);
        return;
      }
      stop = linkFiles(pane, threadId, {
        find: async (names) => (await rpc.call("files_find", { threadId, names })).files,
        open: (target, lines) => {
          clearTimeout(timer);
          const until = Date.now() + READY_MS;
          const location = lines === null ? null : { kind: "range" as const, startLine: lines.start, endLine: lines.end };
          const attempt = () => {
            if (now.current.experimental_openFilePreview({ target, location })) return;
            if (Date.now() < until) timer = setTimeout(attempt, RETRY_MS);
            else toast.error(strings().fileFailed);
          };
          attempt();
        },
      });
    };
    start();
    return () => {
      clearTimeout(timer);
      stop?.();
    };
  }, [rpc, threadId]);

  return <span ref={marker} hidden />;
}
