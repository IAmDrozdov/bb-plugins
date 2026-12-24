// The notification switch's server side: changes the mode and notifies in the "blocked" one.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { isOurs, leaveMode, modeOf, NOTIFY, notifySettingsSchema, savedSchema, switchMode, threadLevelSchema, type NotifyMode, type NotifySettings, type Reason, type Saved } from "./notify";
import { createNotifyWatch, type Verdict, type Wait } from "./notify-watch";
import { hasQuestions } from "./questions";

const PUSH = "push-notifications";
const WAITS = "notify-waits";
const waitsSchema = z.record(z.string(), z.object({ since: z.number(), form: z.boolean() })).catch({});
/** bb refuses a longer text instead of cutting it, and shows no more than this. */
const BODY_MAX = 180;
const RUNNING = new Set(["active", "starting", "pending", "stopping"]);

type Pending = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["interactions"]["list"]>>[number];

const firstLine = (text: string): string => text.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "";

function describe({ payload }: Pending): string {
  if (payload.kind === "user_question") return firstLine(payload.questions[0]?.prompt ?? "") || "Агент задал вопрос";
  if (payload.kind === "approval") return payload.subject.kind === "command" ? `Просит разрешить: ${firstLine(payload.subject.command)}` : "Просит разрешение";
  return "title" in payload ? payload.title : "Ждёт вашего ответа";
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createNotify(bb: BbPluginApi) {
  const read = async () => {
    const [{ values }, stored] = await Promise.all([bb.sdk.plugins.getSettings({ pluginId: PUSH }), bb.storage.kv.get<unknown>(NOTIFY)]);
    return { now: notifySettingsSchema.parse(values), saved: savedSchema.nullable().catch(null).parse(stored ?? null) };
  };
  const write = (values: NotifySettings) => bb.sdk.plugins.updateSettings({ pluginId: PUSH, values });
  const remember = (saved: Saved | null) => (saved === null ? bb.storage.kv.delete(NOTIFY) : bb.storage.kv.set(NOTIFY, saved));

  // One at a time: a read between the two writes of a change would see half of it.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const next = last.then(job);
    last = next.catch(() => undefined);
    return next;
  };

  let published: NotifyMode | null = null;
  const publish = (mode: NotifyMode): NotifyMode => {
    if (mode !== published) bb.realtime.publish(NOTIFY, mode);
    published = mode;
    return mode;
  };

  const mode = () =>
    inTurn(async () => {
      const { now, saved } = await read();
      const current = modeOf(now, saved);
      if (current === "all" && saved !== null) {
        await write(leaveMode(now, saved));
        await remember(null);
      }
      return publish(current);
    });

  const setMode = (wanted: NotifyMode) =>
    inTurn(async () => {
      const { now, saved } = await read();
      const change = switchMode(wanted, now, saved);
      // The way back is stored before the settings change, and dropped only after they are back.
      if (change.saved !== null) await remember(change.saved);
      await write(change.next);
      if (change.saved === null) await remember(null);
      return publish(modeOf(change.next, change.saved));
    });

  async function check(threadId: string, wait: Wait): Promise<Verdict> {
    if ((await mode()) !== "blocked") return "done";
    const thread = await bb.sdk.threads.get({ threadId });
    if (thread.visibility !== "visible" || thread.archivedAt !== null || thread.deletedAt !== null) return "done";
    if ((thread.lastReadAt ?? 0) >= wait.since) return "done";

    let reason: Reason;
    let body: string;
    const question = (await bb.sdk.threads.interactions.list({ threadId })).find(({ status }) => status === "pending");
    if (question !== undefined) [reason, body] = ["question", describe(question)];
    else {
      // A queued message, bb's own retry or the user's next one, moves the thread on, unless it failed itself.
      if (thread.queuedMessageCount > 0) {
        const [row] = await bb.sdk.threads.list({ threadIds: [threadId], limit: 1 });
        if (row?.queuedWork !== "failed") return "busy";
      }
      if (thread.status === "error") [reason, body] = ["error", "Остановился с ошибкой"];
      else if (thread.status === "idle" && wait.form) {
        if (thread.activeBackgroundAgentCount > 0) return "busy";
        const children = await bb.sdk.threads.list({ parentThreadId: threadId, archived: false, limit: 200 });
        if (children.some(({ status }) => RUNNING.has(status))) return "busy";
        [reason, body] = ["form", "Ждёт ответа на вопросы"];
      } else return "done";
    }

    const { threads } = await bb.sdk.plugins.callRpc({
      pluginId: PUSH,
      method: "threadNotifications.list",
      input: { threadIds: [threadId] },
      outputSchema: z.object({ threads: z.record(z.string(), threadLevelSchema) }),
    });
    if (!isOurs(reason, threads[threadId])) return "done";
    await bb.sdk.plugins.callRpc({
      pluginId: PUSH,
      method: "notifications.send",
      input: { title: thread.title || thread.titleFallback || "Чат ждёт вас", body: body.slice(0, BODY_MAX), threadId },
      outputSchema: z.unknown(),
    });
    return "done";
  }

  let saving: Promise<unknown> = Promise.resolve();
  const watch = createNotifyWatch({
    check,
    onError: (id, error) => bb.log.warn(`Notification of ${id}: ${message(error)}`),
    save: (waits) => {
      saving = saving.then(() => bb.storage.kv.set(WAITS, waits)).catch((error) => bb.log.warn(`Notification waits: ${message(error)}`));
    },
  });
  bb.storage.kv.get<unknown>(WAITS).then(
    (stored) => watch.restore(waitsSchema.parse(stored ?? {})),
    (error) => bb.log.warn(`Notification waits: ${message(error)}`),
  );
  bb.events.on("interaction.pending", ({ thread }) => watch.start(thread.id, false));
  bb.events.on("thread.failed", ({ thread }) => watch.start(thread.id, false));
  bb.events.on("thread.idle", ({ thread, lastAssistantText }) => (hasQuestions(lastAssistantText ?? "") ? watch.start(thread.id, true) : watch.noForm(thread.id)));
  bb.events.on("experimental_thread.events", ({ thread }) => watch.stir(thread.id));
  bb.onDispose(() => watch.dispose());
  // bb says so when any plugin's settings change, its own settings page included.
  bb.onDispose(
    bb.sdk.subscribe({
      event: "system:changed",
      callback: ({ changes }) => {
        if (changes.includes("plugins-changed")) mode().catch((error) => bb.log.warn(`Notification mode: ${message(error)}`));
      },
    }),
  );

  return { mode, setMode };
}
