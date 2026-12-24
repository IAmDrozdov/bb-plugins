import { useEffect, useState } from "react";
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import type { ExperimentalThreadTabProps } from "@get-bb/plugin-sdk/app";
import { mobileReport } from "./mobile-report.js";
import { SAVED_REPORT_CHANGE, type SavedVersion } from "./saved-contract.js";
import type { savedReportContract } from "./server.js";

export function SavedReportsPanel({ threadId }: ExperimentalThreadTabProps) {
  return <ReportList key={threadId} threadId={threadId} />;
}

function ReportList({ threadId }: { threadId: string }) {
  const rpc = useRpc<typeof savedReportContract>();
  const navigate = useBbNavigate();
  const [versions, setVersions] = useState<SavedVersion[] | null>(null);
  const [listError, setListError] = useState<string>();
  const [selectedId, setSelectedId] = useState<number>();
  const [preview, setPreview] = useState<{ id: number; html: string }>();
  const [previewError, setPreviewError] = useState<{ id: number; message: string }>();
  const [revision, refresh] = useState(0);
  // The first click on Delete arms it, the second deletes.
  const [armedId, setArmedId] = useState<number>();

  useEffect(() => {
    const onSaved = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === threadId) refresh((count) => count + 1);
    };
    const onFocus = () => refresh((count) => count + 1);
    window.addEventListener(SAVED_REPORT_CHANGE, onSaved);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener(SAVED_REPORT_CHANGE, onSaved);
      window.removeEventListener("focus", onFocus);
    };
  }, [threadId]);

  useEffect(() => {
    let active = true;
    void rpc.call("list_saved", { threadId }).then((result) => {
      if (active) {
        setVersions(result);
        setListError(undefined);
      }
    }, (error: unknown) => {
      if (active) setListError(error instanceof Error ? error.message : "Could not load saved reports.");
    });
    return () => { active = false; };
  }, [rpc, threadId, revision]);

  useEffect(() => {
    if (selectedId === undefined) return;
    let active = true;
    void rpc.call("read_saved", { threadId, id: selectedId }).then((result) => {
      if (active) setPreview({ id: selectedId, html: mobileReport(result.html) });
    }, (error: unknown) => {
      if (active) setPreviewError({
        id: selectedId,
        message: error instanceof Error ? error.message : "Could not open this version.",
      });
    });
    return () => { active = false; };
  }, [rpc, threadId, selectedId]);

  const selected = versions?.find((version) => version.id === selectedId);
  // Removed from the chat menu: nothing stays selected.
  if (versions && selectedId !== undefined && !selected) setSelectedId(undefined);
  const groups = new Map<string, SavedVersion[]>();
  for (const version of versions ?? []) {
    const group = groups.get(version.sourceKey);
    if (group) group.push(version);
    else groups.set(version.sourceKey, [version]);
  }
  const selectedVersions = selected ? groups.get(selected.sourceKey) : undefined;

  async function remove(version: SavedVersion) {
    setArmedId(undefined);
    try {
      await rpc.call("remove_saved", { threadId, id: version.id });
      setSelectedId(selectedVersions?.find((other) => other.id !== version.id)?.id);
      refresh((count) => count + 1);
    } catch (error) {
      setListError(error instanceof Error ? error.message : "Could not delete this version.");
    }
  }

  return (
    <section className="bb-saved-reports">
      {listError && <p role="alert">{listError} <button type="button" onClick={() => refresh((n) => n + 1)}>Retry</button></p>}
      {!listError && versions === null && <p role="status">Loading saved reports…</p>}
      {versions?.length === 0 && <p>Use Save for later on an HTML report to see it here.</p>}
      {groups.size > 0 && (
        <ul className="bb-saved-report-list" aria-label="Saved reports">
          {Array.from(groups, ([key, [latest, ...older]]) => (
            <li key={key}>
              <button type="button" aria-pressed={selected?.sourceKey === key} onClick={() => setSelectedId(latest.id)}>
                <span>{latest.title}</span>
                {older.length > 0 && <small>{older.length + 1} versions</small>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {selected && (
        <div className="bb-saved-report-preview">
          <div className="bb-saved-report-tools">
            <label>
              Version{" "}
              <select value={selected.id} onChange={(event) => setSelectedId(Number(event.target.value))}>
                {selectedVersions?.map((version) => (
                  <option value={version.id} key={version.id}>{version.version} · {new Date(version.savedAt).toLocaleString()}</option>
                ))}
              </select>
            </label>
            {selected.messageSeq !== null && (
              <button type="button" onClick={() => navigate.toThread(threadId, { messageSeq: selected.messageSeq ?? undefined })}>
                Open source in chat
              </button>
            )}
            <button
              type="button"
              data-armed={armedId === selected.id || undefined}
              title={`Version ${selected.version} cannot be brought back`}
              onClick={() => (armedId === selected.id ? void remove(selected) : setArmedId(selected.id))}
              onBlur={() => setArmedId(undefined)}
            >
              {armedId === selected.id ? "Really delete?" : "Delete version"}
            </button>
          </div>
          {preview?.id === selected.id ? (
            <iframe title={selected.title} srcDoc={preview.html} sandbox="allow-scripts allow-forms" />
          ) : previewError?.id === selected.id ? (
            <p role="alert">{previewError.message}</p>
          ) : <p role="status">Loading preview…</p>}
        </div>
      )}
    </section>
  );
}
