// Which threads ended their last turn with a `questions` form that nobody answered yet.
import { useEffect, useMemo, useRef, useState } from "react";
import { useRpc, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";

const MAX_IDS = 200;

/** A new turn answers the form, so only a thread at rest can ask; the stamp changes with every turn. */
const stampOf = (thread: PluginSidebarThread): string | null =>
  thread.status !== "idle" || thread.indicator === "queued-failed" || thread.isHidden || thread.isArchived
    ? null
    : `${thread.latestAttentionAt} ${thread.experimental_statusChangedAt}`;

export function useAsking(threads: readonly PluginSidebarThread[]): ReadonlySet<string> {
  const rpc = useRpc<typeof rpcContract>();
  const [known, setKnown] = useState<ReadonlyMap<string, { stamp: string; asks: boolean }>>(new Map());
  const reading = useRef(new Map<string, string>());

  useEffect(() => {
    const stamps = new Map<string, string>();
    for (const thread of threads) {
      const stamp = stampOf(thread);
      if (stamp !== null && known.get(thread.id)?.stamp !== stamp && reading.current.get(thread.id) !== stamp) stamps.set(thread.id, stamp);
      if (stamps.size === MAX_IDS) break;
    }
    if (stamps.size === 0) return;
    for (const [id, stamp] of stamps) reading.current.set(id, stamp);
    rpc.call("asking", { threadIds: [...stamps.keys()] }).then(
      (asks) => setKnown((now) => new Map([...now, ...[...stamps].map(([id, stamp]) => [id, { stamp, asks: asks.includes(id) }] as const)])),
      // Read again on the next change of the list.
      () => stamps.forEach((stamp, id) => reading.current.get(id) === stamp && reading.current.delete(id)),
    );
  }, [rpc, threads, known]);

  return useMemo(
    () => new Set(threads.filter((thread) => {
      const fact = known.get(thread.id);
      return fact?.asks === true && fact.stamp === stampOf(thread);
    }).map((thread) => thread.id)),
    [threads, known],
  );
}
