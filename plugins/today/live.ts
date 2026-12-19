// Loading one RPC read and keeping it current.
import { useCallback, useEffect, useRef, useState } from "react";
import type { SetStateAction } from "react";
import { useRealtimeConnectionState } from "@get-bb/plugin-sdk/app";

export function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export interface Loaded<T> {
  /** Null until the first read lands. */
  data: T | null;
  error: string | null;
  reload: () => Promise<void>;
  /** A local change; a read that started before it is dropped when it lands. */
  setData: (next: SetStateAction<T | null>) => void;
  setError: (error: string | null) => void;
}

/** Calls `handler` each time the page becomes visible again. */
export function useBecameVisible(handler: () => void): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const onChange = () => {
      if (document.visibilityState === "visible") latest.current();
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
}

/**
 * Reads on mount, when `key` changes, when the page becomes visible (a new day may have
 * begun) and when the realtime socket comes back (signals are not replayed).
 */
export function useLoad<T>(load: () => Promise<T>, key: unknown = null): Loaded<T> {
  const [data, setState] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(load);
  latest.current = load;
  // Only the newest read may land: an older one would undo what the screen already shows.
  const newest = useRef(0);

  const reload = useCallback(() => {
    const mine = ++newest.current;
    return latest.current().then(
      (value) => {
        if (mine !== newest.current) return;
        setState(value);
        setError(null);
      },
      (cause: unknown) => {
        if (mine === newest.current) setError(message(cause));
      },
    );
  }, []);
  const setData = useCallback((next: SetStateAction<T | null>) => {
    newest.current += 1;
    setState(next);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, key]);
  useBecameVisible(() => void reload());

  const connection = useRealtimeConnectionState();
  const dropped = useRef(false);
  useEffect(() => {
    if (connection === "reconnecting") dropped.current = true;
    else if (connection === "connected" && dropped.current) {
      dropped.current = false;
      void reload();
    }
  }, [connection, reload]);

  return { data, error, reload, setData, setError };
}
