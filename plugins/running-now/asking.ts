// Which threads ended their last turn with a `questions` form that nobody answered yet.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useRpc, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";

const MAX_IDS = 200;

/** A new turn answers the form, so only a thread at rest can ask; the stamp changes with every turn. */
const stampOf = (thread: PluginSidebarThread): string | null =>
  thread.status !== "idle" || thread.indicator === "queued-failed" || thread.isHidden || thread.isArchived
    ? null
    : `${thread.latestAttentionAt} ${thread.experimental_statusChangedAt}`;

// One store for the whole bundle: the sidebar and the New thread screen share every read.
let known: ReadonlyMap<string, { stamp: string; asks: boolean }> = new Map();
const reading = new Map<string, string>();
const readers = new Set<() => void>();
const readKnown = () => known;

function subscribe(update: () => void) {
  readers.add(update);
  return () => {
    readers.delete(update);
  };
}

export function useAsking(threads: readonly PluginSidebarThread[]): ReadonlySet<string> {
  const rpc = useRpc<typeof rpcContract>();
  const facts = useSyncExternalStore(subscribe, readKnown, readKnown);

  useEffect(() => {
    const stamps = new Map<string, string>();
    for (const thread of threads) {
      const stamp = stampOf(thread);
      if (stamp !== null && facts.get(thread.id)?.stamp !== stamp && reading.get(thread.id) !== stamp) stamps.set(thread.id, stamp);
      if (stamps.size === MAX_IDS) break;
    }
    if (stamps.size === 0) return;
    for (const [id, stamp] of stamps) reading.set(id, stamp);
    rpc.call("asking", { threadIds: [...stamps.keys()] }).then(
      (asks) => {
        // A slower answer to an older read must not overwrite a newer one.
        const fresh = [...stamps].filter(([id, stamp]) => reading.get(id) === stamp);
        if (fresh.length === 0) return;
        known = new Map([...known, ...fresh.map(([id, stamp]) => [id, { stamp, asks: asks.includes(id) }] as const)]);
        for (const reader of readers) reader();
      },
      // Read again on the next change of the list.
      () => stamps.forEach((stamp, id) => reading.get(id) === stamp && reading.delete(id)),
    );
  }, [rpc, threads, facts]);

  return useMemo(
    () => new Set(threads.filter((thread) => {
      const fact = facts.get(thread.id);
      return fact?.asks === true && fact.stamp === stampOf(thread);
    }).map((thread) => thread.id)),
    [threads, facts],
  );
}
