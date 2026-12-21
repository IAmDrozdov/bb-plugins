import { useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { detailContract } from "./server";
import type { AgentDetails, AgentRequest } from "./schema";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "./components/ui/dialog";
import { AnimatedHeight } from "./motion";

export function AgentInspector({ request }: { request: AgentRequest }) {
  const rpc = useRpc<typeof detailContract>();
  const [detail, setDetail] = useState<AgentDetails>();
  const [large, expand] = useState(false);
  const [side, setSide] = useState<"input" | "output">("input");
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [version, refresh] = useState(0);
  useEffect(() => {
    let current = true;
    setBusy(true);
    setFailed(false);
    rpc.call("agent", request).then(
      (result) => {
        if (!current) return;
        if (result) setDetail(result);
        else setFailed(true);
        setBusy(false);
      },
      () => {
        if (current) {
          setFailed(true);
          setBusy(false);
        }
      },
    );
    return () => {
      current = false;
    };
  }, [request, rpc, version]);

  const preview = side === "input" ? detail?.inputPreview : detail?.outputPreview;
  const waiting = detail?.status === "running" || detail?.status === "queued";
  const content = (
    <div className="tu-inspector">
      <div className="tu-io-head">
        <div className="tu-io-switch">
          {(["input", "output"] as const).map((key) => (
            <button type="button" key={key} aria-pressed={key === side} onClick={() => setSide(key)}>
              {key === "input" ? "Input" : "Output"}
              {detail?.tokens && <span> {detail.tokens[key].toLocaleString("en-US")} tok</span>}
            </button>
          ))}
        </div>
        <div>
          {!large && (
            <button type="button" className="tu-io-refresh" onClick={() => expand(true)}>
              Expand
            </button>
          )}
          <button
            type="button"
            className="tu-io-refresh"
            disabled={busy}
            onClick={() => refresh((n) => n + 1)}
          >
            {busy ? "Loading…" : failed ? "Retry" : "Refresh"}
          </button>
        </div>
      </div>
      <AnimatedHeight>
        <div className="tu-io-body" aria-live="polite">
          {failed && <div>Agent details unavailable.{detail && " Showing the last snapshot."}</div>}
          {detail && (
            <>
              <div className="tu-io-state">
                {[
                  detail.status,
                  detail.cached && "cached",
                  detail.reported != null &&
                    !detail.tokens &&
                    detail.reported.toLocaleString("en-US") + " tokens reported",
                  preview && "Preview only",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
              {detail.error && <div>{detail.error}</div>}
              {detail[side] ? (
                <pre key={side} tabIndex={0}>
                  {detail[side]}
                </pre>
              ) : (
                <div>
                  {side === "input"
                    ? "No recorded input."
                    : waiting
                      ? "Waiting for the agent’s result. Refresh to check again."
                      : "No recorded output."}
                </div>
              )}
            </>
          )}
        </div>
      </AnimatedHeight>
    </div>
  );
  return (
    <>
      {content}
      <Dialog open={large} onOpenChange={expand}>
        <DialogContent className="max-h-[90dvh] w-full md:w-[96vw] max-w-4xl overflow-y-auto p-4">
          <div className="flex items-center justify-between gap-2">
            <DialogTitle className="break-all pr-6">{request.label}</DialogTitle>
            <DialogClose type="button" className="min-h-11 px-2 text-sm md:hidden">
              Close
            </DialogClose>
          </div>
          <DialogDescription className="sr-only">Workflow agent input and output</DialogDescription>
          <div className="tu-io-large">{content}</div>
        </DialogContent>
      </Dialog>
    </>
  );
}
