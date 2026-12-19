// Finds and caches what bb's thread events say about a background task.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { readEnd, readParent, readProgressOutput, readStart, type RawEvent, type TaskEnd, type TaskParent, type TaskStart } from "./events";

type Sdk = BbPluginApi["sdk"];
type EventType = NonNullable<Parameters<Sdk["threads"]["events"]["list"]>[0]["types"]>[number];

const PAGE = 100;
/** How far back a running task's start is looked for: 40 pages of started items. */
const START_PAGES = 40;
const MAX_ENTRIES = 500;
/** Pauses before looking again for a start not found: a new task's item can land a moment late, an old one is costly. */
const MISS_RETRY_MS = [5_000, 60_000, 300_000, 900_000] as const;

export interface Entry {
  threadId: string;
  start: TaskStart;
  parent: TaskParent | null;
  parentTries: number;
  end: TaskEnd | null;
  progressOutput: string | null;
  scannedSeq: number;
}

const keyOf = (threadId: string, itemId: string) => `${threadId}\n${itemId}`;
const seqOf = (event: RawEvent) => (typeof event.seq === "number" ? event.seq : Number(event.seq));

export class TaskIndex {
  private readonly entries = new Map<string, Entry>();
  private readonly misses = new Map<string, { at: number; count: number }>();

  constructor(private readonly sdk: () => Sdk) {}

  private page(threadId: string, types: [EventType, ...EventType[]], cursor: { afterSeq?: number; beforeSeq?: number }, order: "asc" | "desc", signal?: AbortSignal) {
    return this.sdk().threads.events.list({ threadId, types, order, limit: PAGE, signal, ...cursor }) as Promise<RawEvent[]>;
  }

  private remember(entry: Entry) {
    const key = keyOf(entry.threadId, entry.start.itemId);
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  cached(threadId: string, itemId: string): Entry | null {
    return this.entries.get(keyOf(threadId, itemId)) ?? null;
  }

  /** The entries of these tasks; one backward pass over the thread's started items finds all that are missing. */
  async starts(threadId: string, itemIds: readonly string[], signal?: AbortSignal): Promise<Map<string, Entry>> {
    const found = new Map<string, Entry>();
    const now = Date.now();
    const wanted = new Set<string>();
    for (const itemId of itemIds) {
      const entry = this.cached(threadId, itemId);
      if (entry !== null) found.set(itemId, entry);
      else if (this.mayRetry(keyOf(threadId, itemId), now)) wanted.add(itemId);
    }
    let beforeSeq: number | undefined;
    for (let page = 0; wanted.size > 0 && page < START_PAGES; page++) {
      const events = await this.page(threadId, ["item/started"], beforeSeq === undefined ? {} : { beforeSeq }, "desc", signal);
      for (const event of events) {
        for (const itemId of wanted) {
          const start = readStart(event, itemId);
          if (start === null) continue;
          const entry: Entry = { threadId, start, parent: null, parentTries: 0, end: null, progressOutput: null, scannedSeq: start.seq };
          this.remember(entry);
          found.set(itemId, entry);
          wanted.delete(itemId);
          break;
        }
      }
      if (events.length < PAGE) break;
      beforeSeq = seqOf(events[events.length - 1]!);
    }
    for (const itemId of wanted) {
      const key = keyOf(threadId, itemId);
      this.misses.set(key, { at: now, count: (this.misses.get(key)?.count ?? 0) + 1 });
    }
    if (this.misses.size > MAX_ENTRIES) this.misses.clear();
    return found;
  }

  private mayRetry(key: string, now: number): boolean {
    const miss = this.misses.get(key);
    if (miss === undefined) return true;
    return now - miss.at >= MISS_RETRY_MS[Math.min(miss.count, MISS_RETRY_MS.length) - 1]!;
  }

  async start(threadId: string, itemId: string, signal?: AbortSignal): Promise<Entry | null> {
    return (await this.starts(threadId, [itemId], signal)).get(itemId) ?? null;
  }

  /** The tool call that started the task: a command's full text and output file, an agent's label. */
  async parent(entry: Entry, signal?: AbortSignal): Promise<TaskParent | null> {
    // The tool call's own item can land a moment after the task's; look a few times before giving up.
    if (entry.parent !== null || entry.parentTries >= 5) return entry.parent;
    entry.parentTries++;
    const id = entry.start.parentToolCallId;
    if (id !== null) {
      if (entry.start.kind === "command") {
        // The command's own item completes right after its task starts, with the output path in its text.
        let afterSeq = Math.max(0, entry.start.seq - 20);
        for (let page = 0; page < 5 && entry.parent === null; page++) {
          const events = await this.page(entry.threadId, ["item/completed"], { afterSeq }, "asc", signal);
          for (const event of events) entry.parent ??= readParent(event, id);
          if (events.length < PAGE) break;
          afterSeq = seqOf(events[events.length - 1]!);
        }
      } else {
        const events = await this.page(entry.threadId, ["item/started"], { beforeSeq: entry.start.seq }, "desc", signal);
        for (const event of events) entry.parent ??= readParent(event, id);
      }
    }
    if (id === null) entry.parentTries = 5;
    return entry.parent;
  }

  /** Reads progress and completion events since the last call; the end, once seen, is kept. */
  async refresh(entry: Entry, signal?: AbortSignal): Promise<void> {
    for (let page = 0; page < 10 && entry.end === null; page++) {
      const events = await this.page(
        entry.threadId,
        ["item/backgroundTask/progress", "item/backgroundTask/completed"],
        { afterSeq: entry.scannedSeq },
        "asc",
        signal,
      );
      for (const event of events) {
        entry.progressOutput = readProgressOutput(event, entry.start.itemId) ?? entry.progressOutput;
        entry.end ??= readEnd(event, entry.start.itemId);
      }
      if (events.length > 0) entry.scannedSeq = seqOf(events[events.length - 1]!);
      if (events.length < PAGE) break;
    }
  }
}
