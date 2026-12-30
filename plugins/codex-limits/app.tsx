// Says in bb's error row which Codex limit ran out and what happens next. See README.md.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { definePluginApp, useRealtime, useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import type { Limit } from "./limits";
import { readErrorRows, sameRows, watchErrorRows, type ErrorRow } from "./rows";
import { languageOf, saidBy, textOf } from "./text";
import "./app.css";

const MAX_TIMER_MS = 2 ** 31 - 1;

function useErrorRows(): ErrorRow[] {
  const [rows, setRows] = useState<ErrorRow[]>([]);
  useEffect(() => {
    const sync = () => {
      const next = readErrorRows();
      setRows((previous) => (sameRows(previous, next) ? previous : next));
    };
    sync();
    return watchErrorRows(sync);
  }, []);
  return rows;
}

/** Stands in for bb's own text, which stays in the row and comes back with the plugin gone. */
function Note({ element, limit }: { element: HTMLElement; limit: Limit }) {
  const [place, setPlace] = useState<HTMLElement | null>(null);
  const [now, setNow] = useState(Date.now);
  const language = languageOf(useSettings().values?.language);
  useLayoutEffect(() => {
    const added = document.createElement("div");
    element.append(added);
    element.dataset.codexLimit = "";
    setPlace(added);
    return () => {
      added.remove();
      delete element.dataset.codexLimit;
    };
  }, [element]);
  useEffect(() => {
    const left = limit.resetsAt - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(left + 1_000, MAX_TIMER_MS));
    return () => clearTimeout(timer);
  }, [limit.resetsAt]);
  if (place === null) return null;
  const { title, body } = textOf(limit, now, language);
  return createPortal(
    <div data-codex-limit-note role="status" title={saidBy(limit.said, language)}>
      <svg viewBox="0 0 16 16" aria-hidden>
        <circle cx="8" cy="8" r="6.25" />
        <path d="M8 4.5V8l2.25 1.5" />
      </svg>
      <p>
        <b>{title}</b>
        {body}
      </p>
    </div>,
    place,
  );
}

function ThreadNotes({ threadId, rows }: { threadId: string; rows: ErrorRow[] }) {
  const rpc = useRpc<typeof rpcContract>();
  const [limits, setLimits] = useState<Limit[]>([]);
  const seqs = [...new Set(rows.map(({ seq }) => seq))].sort((a, b) => b - a).slice(0, 100).join();
  const asked = useRef(0);
  const load = useCallback(() => {
    const turn = ++asked.current;
    rpc.call("limits", { threadId, seqs: seqs.split(",").map(Number) }).then(
      (result) => turn === asked.current && setLimits(result.limits),
      (error: unknown) => console.error("codex-limits: the limits were not read", error),
    );
  }, [rpc, threadId, seqs]);
  useEffect(load, [load]);
  useRealtime("changed", (payload) => {
    if ((payload as { threadId?: unknown } | null)?.threadId === threadId) load();
  });
  return rows.map(({ element, seq }, index) => {
    const limit = limits.find((each) => each.seq === seq);
    return limit === undefined ? null : <Note key={`${seq}:${index}`} element={element} limit={limit} />;
  });
}

function Notes() {
  const rows = useErrorRows();
  return [...new Set(rows.map(({ threadId }) => threadId))].map((threadId) => (
    <ThreadNotes key={threadId} threadId={threadId} rows={rows.filter((row) => row.threadId === threadId)} />
  ));
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "notes", component: Notes });
});
