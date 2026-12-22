// The threads the user marked "ready to push": finished locally, only the push and the review are left.
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { READY } from "./ready-channel";
import type { rpcContract } from "./server";

// One store for the whole bundle: the sidebar, the New thread screen and the thread menu share one read.
const NONE: ReadonlySet<string> = new Set();
let marked = NONE;
let loaded = false;
let loading: Promise<void> | null = null;
const readers = new Set<() => void>();
const read = () => marked;

function subscribe(update: () => void) {
  readers.add(update);
  return () => {
    readers.delete(update);
  };
}

function store(ids: readonly string[]) {
  if (ids.length === marked.size && ids.every((id) => marked.has(id))) return;
  marked = new Set(ids);
  for (const reader of readers) reader();
}

const fail = (error: unknown): void => {
  toast.error(`Готово к пушу: ${error instanceof Error ? error.message : String(error)}`);
};

type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;

/** One read at a time, whoever asks; a failed first read is tried again by the next part of the page that mounts. */
function load(rpc: Rpc) {
  loading ??= rpc
    .call("ready")
    .then((ids) => {
      loaded = true;
      store(ids);
    }, fail)
    .finally(() => {
      loading = null;
    });
}

export function useReady(): ReadonlySet<string> {
  const rpc = useRpc<typeof rpcContract>();
  useEffect(() => {
    if (!loaded) load(rpc);
  }, [rpc]);
  useRealtime(READY, (payload) => {
    if (Array.isArray(payload)) store(payload.filter((id) => typeof id === "string"));
  });
  // Signals are not replayed after a lost connection.
  const connection = useRealtimeConnectionState();
  const dropped = useRef(false);
  useEffect(() => {
    if (connection === "reconnecting") dropped.current = true;
    else if (connection === "connected" && dropped.current) {
      dropped.current = false;
      load(rpc);
    }
  }, [connection, rpc]);
  return useSyncExternalStore(subscribe, read, read);
}

/** The marks and the way to change them, for the thread menu. */
export function useReadyToggle() {
  const rpc = useRpc<typeof rpcContract>();
  const ready = useReady();
  // A stable value: bb derives every menu again when it changes.
  return useMemo(
    () => ({ ready, set: (threadIds: string[], on: boolean): Promise<void> => rpc.call("setReady", { threadIds, ready: on }).then(store, fail) }),
    [rpc, ready],
  );
}
