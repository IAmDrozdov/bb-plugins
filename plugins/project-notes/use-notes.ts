// The notes on screen: loaded once, saved as the user types, kept current across windows.
import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract } from "./server";
import { NOTES_CHANGED } from "./shared";
import type { Strings } from "./strings";

export const SAVE_DELAY_MS = 400;

type SaveStatus = "saving" | "failed";
export interface NotesState {
  status: Readonly<Record<string, SaveStatus | undefined>>;
  /** Null until the first read lands: an editor opened earlier would overwrite a note it did not show. */
  notes: Readonly<Record<string, string>> | null;
  edit: (projectId: string, body: string) => void;
  /** Saves what was typed now instead of after the delay. */
  flush: () => void;
}

const reason = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function useNotes(t: Strings): NotesState {
  // In a ref: a change of language must not read or save the notes again.
  const words = useRef(t);
  words.current = t;
  const [status, setStatus] = useState<NotesState["status"]>({});
  const rpc = useRpc<typeof rpcContract>();
  const [notes, setNotes] = useState<Readonly<Record<string, string>> | null>(null);
  /** Typed text the server has not confirmed yet. */
  const unsaved = useRef(new Map<string, string>());
  // Only the newest read may land, and none that began before an edit: it would undo typed text.
  const newest = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saving = useRef<Promise<void>>(Promise.resolve());

  const reload = useCallback(() => {
    const mine = ++newest.current;
    rpc.call("list").then(
      (saved) => {
        if (mine === newest.current) setNotes({ ...saved, ...Object.fromEntries(unsaved.current) });
      },
      (cause: unknown) => {
        if (mine === newest.current) toast.error(words.current.notLoaded(reason(cause)), { id: "project-notes-load" });
      },
    );
  }, [rpc]);

  // One save at a time: an older text must not reach the server after a newer one.
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    saving.current = saving.current.then(async () => {
      for (const [projectId, body] of [...unsaved.current]) {
        const mark = (next?: SaveStatus) => setStatus(current =>
          current[projectId] === next ? current : { ...current, [projectId]: next });
        const slow = setTimeout(() => mark("saving"), 650);
        try {
          await rpc.call("save", { projectId, body });
          if (unsaved.current.get(projectId) === body) unsaved.current.delete(projectId);
          mark();
        } catch (cause) {
          mark("failed");
          toast.error(words.current.notSaved(reason(cause)), { id: "project-notes-save" });
        } finally {
          clearTimeout(slow);
        }
      }
    });
  }, [rpc]);

  const edit = useCallback(
    (projectId: string, body: string) => {
      newest.current += 1;
      unsaved.current.set(projectId, body);
      setNotes((current) => ({ ...current, [projectId]: body }));
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, SAVE_DELAY_MS);
    },
    [flush],
  );

  useEffect(reload, [reload]);
  useRealtime(NOTES_CHANGED, reload);

  // Signals are not replayed after a lost connection, and saves made during it failed.
  const connection = useRealtimeConnectionState();
  const dropped = useRef(false);
  useEffect(() => {
    if (connection === "reconnecting") dropped.current = true;
    else if (connection === "connected" && dropped.current) {
      dropped.current = false;
      flush();
      reload();
    }
  }, [connection, flush, reload]);

  // The window may close, or the plugin reload, before the delay is over.
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  return { notes, edit, flush, status };
}
