// A report run: one hidden agent thread per click, its last reply kept for the day.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const storedSchema = z.object({
  /** Local day the run started or last settled; the next day the window is empty again. */
  day: z.string(),
  status: z.enum(["running", "done", "failed"]),
  threadId: z.string(),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
  text: z.string().nullable(),
  error: z.string().nullable(),
});
type Stored = z.infer<typeof storedSchema>;

/** `waiting`: the thread holds a question or a permission prompt for the user. */
export const reportSchema = storedSchema.extend({ waiting: z.boolean() });
export type ReportRun = z.infer<typeof reportSchema>;

export const permissionModeSchema = z.enum(["auto", "accept-edits", "full"]);

export interface ReportStart {
  /** Heads the thread's title. */
  title: string;
  projectId: string;
  /** The machine that holds the project's folder. */
  hostId: string;
  command: string;
  providerId: string;
  model: string;
  reasoningLevel: string;
  permissionMode: z.infer<typeof permissionModeSchema>;
}

export interface ReportRuns {
  /** Today's run or one still going; null when there is neither. */
  get(): Promise<ReportRun | null>;
  /** Starts a run. One already going is returned as it is, unless `restart` replaces it. */
  run(restart: boolean): Promise<ReportRun>;
  /** Closes a run whose thread settled while the plugin was not loaded. */
  reconcile(): Promise<void>;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
const blank = (text: string | null): text is null => text === null || text.trim() === "";

export function createReport(
  bb: BbPluginApi,
  options: {
    key: string;
    today: () => string;
    start: () => Promise<ReportStart>;
    changed: () => void;
  },
): ReportRuns {
  // Runs and thread events take turns, so an event never reads a half-written run.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  };

  async function read(): Promise<Stored | null> {
    const stored = storedSchema.safeParse(await bb.storage.kv.get(options.key));
    return stored.success ? stored.data : null;
  }
  async function write(run: Stored): Promise<Stored> {
    await bb.storage.kv.set(options.key, run);
    options.changed();
    return run;
  }
  const done = (run: Stored, text: string) =>
    write({ ...run, day: options.today(), status: "done", finishedAt: Date.now(), text, error: null });
  const fail = (run: Stored, error: string) =>
    write({ ...run, day: options.today(), status: "failed", finishedAt: Date.now(), error });

  // A hidden thread keeps its agent process until it is stopped.
  async function release(threadId: string): Promise<void> {
    try {
      await bb.sdk.threads.stop({ threadId });
    } catch (error) {
      bb.log.warn(`could not stop ${options.key} thread ${threadId}: ${reason(error)}`);
    }
  }

  /** A turn of the run's thread ended with `text`. */
  async function finish(run: Stored, text: string | null): Promise<Stored> {
    if (run.status === "done") {
      // A later turn in the same thread: the user refined the draft there.
      return blank(text) ? run : done(run, text);
    }
    const next = blank(text)
      ? run.status === "running"
        ? await fail(run, "Агент закончил без ответа.")
        : run
      : await done(run, text);
    await release(run.threadId);
    return next;
  }

  bb.events.on("experimental_thread.settled", (event) =>
    inTurn(async () => {
      const run = await read();
      if (run === null || run.threadId !== event.thread.id) return;
      switch (event.outcome) {
        case "completed":
          await finish(run, event.lastAssistantText);
          return;
        case "failed":
          // A finished run keeps its text whatever happens to the thread afterwards.
          if (run.status === "running") await fail(run, event.error ?? "Тред завершился с ошибкой.");
          return;
        case "archived":
        case "deleted":
          if (run.status === "running") await fail(run, "Тред закрыт до ответа.");
          return;
        case "cancelled":
          // A queued follow-up was removed; the turn that is running goes on.
          return;
      }
    }),
  );
  bb.events.on("interaction.pending", ({ thread }) =>
    inTurn(async () => {
      if ((await read())?.threadId === thread.id) options.changed();
    }),
  );

  /** Closes a running run whose thread ended without an event reaching the plugin. */
  async function catchUp(run: Stored): Promise<Stored> {
    if (run.status !== "running") return run;
    let status: string;
    try {
      status = (await bb.sdk.threads.get({ threadId: run.threadId })).status;
    } catch (error) {
      return fail(run, `Тред недоступен: ${reason(error)}`);
    }
    if (status === "error") return fail(run, "Тред завершился с ошибкой.");
    if (status !== "idle") return run;
    // Idle with no reply can be a first message that is still waiting to be sent.
    const { output } = await bb.sdk.threads.output({ threadId: run.threadId });
    return blank(output) ? run : finish(run, output);
  }

  async function waiting(run: Stored): Promise<boolean> {
    if (run.status !== "running") return false;
    try {
      return (await bb.sdk.threads.interactions.list({ threadId: run.threadId })).length > 0;
    } catch {
      return false;
    }
  }
  const shown = async (run: Stored): Promise<ReportRun> => ({ ...run, waiting: await waiting(run) });

  /** The replaced run's thread stops working and leaves the active lists. */
  async function retire(run: Stored): Promise<void> {
    if (run.status === "running") await release(run.threadId);
    try {
      await bb.sdk.threads.archive({ threadId: run.threadId });
    } catch (error) {
      bb.log.warn(`could not archive ${options.key} thread ${run.threadId}: ${reason(error)}`);
    }
  }

  return {
    get: () =>
      inTurn(async () => {
        const stored = await read();
        if (stored === null) return null;
        const run = await catchUp(stored);
        // A run that crosses midnight stays on screen until it settles.
        if (run.status !== "running" && run.day !== options.today()) return null;
        return shown(run);
      }),

    run: (restart) =>
      inTurn(async () => {
        const stored = await read();
        const previous = stored === null ? null : await catchUp(stored);
        if (previous?.status === "running" && !restart) return shown(previous);

        const start = await options.start();
        const day = options.today();
        const thread = await bb.sdk.threads.spawn({
          projectId: start.projectId,
          // The report skills and their history live in the project's own folder.
          environment: {
            type: "provider",
            environmentProviderId: "project-checkout",
            inputs: {},
            machine: { type: "existing", hostId: start.hostId },
          },
          prompt: start.command,
          title: `${start.title} ${day}`,
          providerId: start.providerId,
          model: start.model,
          reasoningLevel: start.reasoningLevel,
          permissionMode: start.permissionMode,
          visibility: "hidden",
        });
        const run = await write({
          day,
          status: "running",
          threadId: thread.id,
          startedAt: Date.now(),
          finishedAt: null,
          text: null,
          error: null,
        });
        if (previous !== null) await retire(previous);
        return { ...run, waiting: false };
      }),

    reconcile: () =>
      inTurn(async () => {
        const run = await read();
        if (run !== null) await catchUp(run);
      }),
  };
}
