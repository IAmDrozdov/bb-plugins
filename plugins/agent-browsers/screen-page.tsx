// The page: which browser, what an agent asks for there, and its live screen.
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import type { BrowserId } from "./browsers";
import { LiveScreen } from "./live-screen";
import { useBrowsers } from "./use-browsers";
import { useStrings } from "./use-strings";

const ORDER = ["personal", "work"] as const satisfies readonly BrowserId[];
const isBrowser = (text: string): text is BrowserId => ORDER.some((id) => id === text);

export function ScreenPage({ subPath }: { subPath: string }) {
  const navigate = useBbNavigate();
  return <Screens chosen={subPath} onChoose={(id) => navigate.toPluginPanel("screen", { subPath: id, replace: true })} />;
}

export function Screens({ chosen, onChoose }: { chosen: string; onChoose: (id: BrowserId) => void }) {
  const { state, read, rpc } = useBrowsers();
  const t = useStrings();
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Chosen once: a request that comes later must not change the screen under someone who types a password.
  const [first, setFirst] = useState<BrowserId | null>(null);
  if (first === null && state !== null) setFirst(state.help[0]?.browser ?? "personal");
  const browser: BrowserId = isBrowser(chosen) ? chosen : (first ?? "personal");
  const help = state?.help.find((item) => item.browser === browser);
  const mode = state?.browsers.find(({ id }) => id === browser)?.mode;

  const run = (work: Promise<unknown>) => {
    setBusy(true);
    setNote(null);
    work.catch((error: unknown) => setNote(error instanceof Error ? error.message : String(error))).finally(() => (setBusy(false), read()));
  };

  return (
    <div className="ab-page">
      <div className="ab-segments" role="tablist">
        {ORDER.map((id) => (
          <button key={id} type="button" role="tab" aria-selected={id === browser} onClick={() => onChoose(id)}>
            {t.names[id]}
            {state?.help.some((item) => item.browser === id) ? <i aria-label={t.waitsHere} /> : null}
          </button>
        ))}
      </div>
      {help === undefined ? null : (
        <div className="ab-help ab-help-page">
          <p className="ab-help-text">
            <b>{help.why}</b>
            <span>{mode === "signin" ? t.doInChrome : t.doOnScreen}</span>
          </p>
          <button type="button" className="ab-primary" disabled={busy} onClick={() => run(rpc.call("helpDone", { id: help.id }))}>
            {t.done}
          </button>
          <button type="button" className="ab-drop" disabled={busy} aria-label={t.remove} title={t.removeHint} onClick={() => run(rpc.call("helpDrop", { id: help.id }))}>
            ×
          </button>
        </div>
      )}
      {note === null ? null : <p className="ab-note">{note}</p>}
      {state === null ? null : mode === "agent" ? (
        <LiveScreen key={browser} browser={browser} asked={help?.tab ?? null} onLost={read} />
      ) : (
        <div className="ab-empty">
          <p>{mode === "signin" ? t.openForSignIn : t.closed}</p>
          <button type="button" className="ab-primary" disabled={busy} onClick={() => run(rpc.call("start", { browser }))}>
            {busy ? t.starting : mode === "signin" ? t.giveBack : t.start}
          </button>
        </div>
      )}
    </div>
  );
}
