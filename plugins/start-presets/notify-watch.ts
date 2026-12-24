// Waits for a thread that needs the user to go quiet: an agent that carries on is not blocked.
export const QUIET_MS = 30_000;
/** Background output can go on for hours, so events stop putting the check off after this long. */
export const PATIENCE_MS = 10 * 60_000;

const RETRIES = 5;

export interface Wait {
  since: number;
  /** The last reply holds a form. */
  form: boolean;
}
/** `busy`: something still runs that will wake the thread, look again later. */
export type Verdict = "done" | "busy";
interface Entry extends Wait {
  timer?: ReturnType<typeof setTimeout>;
  checking: boolean;
  failures: number;
}

interface WatchOptions {
  check(threadId: string, wait: Wait): Promise<Verdict>;
  onError(threadId: string, error: unknown): void;
  /** Every change of what is waited for, to go on with after a restart. */
  save(waits: Record<string, Wait>): void;
}

export function createNotifyWatch({ check, onError, save }: WatchOptions) {
  const entries = new Map<string, Entry>();
  const changed = () => save(Object.fromEntries([...entries].map(([id, { since, form }]) => [id, { since, form }])));

  function arm(threadId: string, entry: Entry) {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void look(threadId, entry), QUIET_MS);
    entry.timer.unref?.();
  }

  function add(threadId: string, { since, form }: Wait) {
    clearTimeout(entries.get(threadId)?.timer);
    const entry: Entry = { since, form, checking: false, failures: 0 };
    entries.set(threadId, entry);
    arm(threadId, entry);
  }

  async function look(threadId: string, entry: Entry) {
    entry.checking = true;
    let verdict: Verdict;
    try {
      verdict = await check(threadId, entry);
      entry.failures = 0;
    } catch (error) {
      onError(threadId, error);
      verdict = ++entry.failures < RETRIES ? "busy" : "done";
    }
    entry.checking = false;
    // A newer question took over during the check.
    if (entries.get(threadId) !== entry) return;
    if (verdict === "busy") return arm(threadId, entry);
    entries.delete(threadId);
    changed();
  }

  return {
    /** The thread asked, failed, or ended its turn on a form. */
    start(threadId: string, form: boolean) {
      add(threadId, { since: Date.now(), form });
      changed();
    },
    /** The turn ended without a form; an open question keeps its wait. */
    noForm(threadId: string) {
      const entry = entries.get(threadId);
      if (entry === undefined || !entry.form) return;
      entry.form = false;
      changed();
    },
    /** The thread did something. During a check it changes nothing, or one question would be told twice. */
    stir(threadId: string) {
      const entry = entries.get(threadId);
      if (entry !== undefined && !entry.checking && Date.now() - entry.since < PATIENCE_MS) arm(threadId, entry);
    },
    /** What was waited for before a restart; anything newer wins. */
    restore(waits: Record<string, Wait>) {
      for (const [threadId, wait] of Object.entries(waits)) if (!entries.has(threadId)) add(threadId, wait);
    },
    dispose() {
      for (const { timer } of entries.values()) clearTimeout(timer);
      entries.clear();
    },
  };
}
