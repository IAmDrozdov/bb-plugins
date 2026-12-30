import { startInput, startOutput, threadIdSchema } from "./contract.js";
import { extractText } from "./extract.js";
import { addMenuItem, type MenuItem } from "./frame-menu.js";
import { callRpc } from "./rpc.js";
import { isRussian } from "./save-item.js";

export function addNarrationItem(frame: Element, toolbar: Element, menuLabel: string, signal: AbortSignal) {
  const rowId = frame.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
  const parent = threadIdSchema.safeParse(rowId?.split(":", 1)[0]);
  if (!parent.success) return;

  const ru = isRussian(frame);
  const label = ru ? "Озвучить" : "Narrate";
  const hint = ru ? "В новом дочернем треде" : "Opens a new subthread";
  let child: string | null = null;

  async function start(item: MenuItem) {
    item.update({ label: ru ? "Готовим…" : "Preparing…", disabled: true });
    try {
      const iframe = frame.querySelector("iframe");
      const report = iframe?.srcdoc ? await extractText(iframe.srcdoc, signal) : "";
      if (!report) throw new Error(ru ? "В отчёте пока нет текста для озвучки." : "No report text yet.");
      const firstLine = report.split("\n", 1)[0]?.trim();
      const fallbackTitle = firstLine && firstLine.length <= 90 ? firstLine : ru ? "HTML-отчёт" : "HTML report";
      const title = iframe?.title.replace(/^inline-vis:?\s*/i, "").trim() || fallbackTitle;
      const request = startInput.parse({ threadId: parent.data, title: title.slice(0, 160), report });
      const thread = startOutput.parse(
        await callRpc("start", request, signal, ru ? "Не удалось создать дочерний тред." : "Could not start a subthread."),
      );
      const project = thread.projectId === "proj_personal" ? "" : `/projects/${encodeURIComponent(thread.projectId)}`;
      child = `${project}/threads/${encodeURIComponent(thread.threadId)}`;
      item.update({ label: ru ? "Открыть озвучку" : "Open narration", hint: ru ? "Тред уже работает" : "The thread is running", disabled: false });
    } catch (error) {
      if (signal.aborted) return;
      item.update({ label, disabled: false });
      item.notify(error instanceof Error ? error.message : (ru ? "Не удалось запустить озвучку." : "Could not start narration."));
    }
  }

  return addMenuItem(toolbar, {
    id: "narrate",
    order: 50,
    icon: "speaker",
    label,
    hint,
    menuLabel,
    stay: true,
    run(item) {
      if (child === null) return void start(item);
      item.close();
      // A click on a link: bb opens the thread itself, or in a new tab with a modifier key.
      const link = document.createElement("a");
      link.href = child;
      link.hidden = true;
      toolbar.append(link);
      link.click();
      link.remove();
    },
  });
}
