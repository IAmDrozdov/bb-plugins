import { startInput, startOutput, threadIdSchema } from "./contract.js";
import { extractText } from "./extract.js";

export const narrationClass = "bb-local-inline-vis-narrate";

export function addNarrationButton(frame: Element, toolbar: Element, signal: AbortSignal) {
  if (toolbar.querySelector(`.${narrationClass}`)) return;
  const rowId = frame.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
  const parent = threadIdSchema.safeParse(rowId?.split(":", 1)[0]);
  if (!parent.success) return;

  const ru = frame.hasAttribute("data-report-frame") && navigator.language.toLowerCase().startsWith("ru");
  const label = ru ? "Озвучить" : "Narrate";
  const menu = document.createElement("details");
  menu.className = "bb-report-more";
  const trigger = document.createElement("summary");
  trigger.setAttribute("aria-label", ru ? "Действия с отчётом" : "Report actions");
  trigger.textContent = "•••";
  const panel = document.createElement("div");
  const note = document.createElement("small");
  note.textContent = ru ? "В новом дочернем треде" : "Opens a new subthread";
  const button = document.createElement("button");
  button.type = "button";
  button.className = narrationClass;
  button.textContent = label;
  const feedback = document.createElement("span");
  feedback.className = "bb-report-feedback";
  feedback.setAttribute("role", "status");
  panel.append(button, note, feedback);
  menu.append(trigger, panel);
  toolbar.append(menu);
  menu.addEventListener("focusout", (event) => {
    if (event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget)) menu.open = false;
  });

  button.addEventListener("click", async () => {
    button.disabled = true;
    button.textContent = ru ? "Готовим…" : "Preparing…";
    feedback.textContent = "";
    try {
      const iframe = frame.querySelector("iframe");
      const report = iframe?.srcdoc ? await extractText(iframe.srcdoc, signal) : "";
      if (!report) throw new Error(ru ? "В отчёте пока нет текста для озвучки." : "No report text yet.");
      const firstLine = report.split("\n", 1)[0]?.trim();
      const fallbackTitle = firstLine && firstLine.length <= 90 ? firstLine : "HTML-отчёт";
      const title = iframe?.title.replace(/^inline-vis:?\s*/i, "").trim() || fallbackTitle;
      const request = startInput.parse({ threadId: parent.data, title: title.slice(0, 160), report });
      const response = await fetch("/api/v1/plugins/inline-vis-wide/rpc/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
        signal,
      });
      const envelope = await response.json();
      if (!response.ok || envelope.ok !== true) {
        throw new Error(envelope.error?.message ?? (ru ? "Не удалось создать дочерний тред." : "Could not start a subthread."));
      }
      const child = startOutput.parse(envelope.result);
      const project = child.projectId === "proj_personal" ? "" : `/projects/${encodeURIComponent(child.projectId)}`;
      const link = document.createElement("a");
      link.className = narrationClass;
      link.href = `${project}/threads/${encodeURIComponent(child.threadId)}`;
      link.textContent = ru ? "Открыть озвучку" : "Open narration";
      menu.replaceWith(link);
    } catch (error) {
      if (signal.aborted) return;
      button.disabled = false;
      button.textContent = label;
      feedback.textContent = error instanceof Error ? error.message : (ru ? "Не удалось запустить озвучку." : "Could not start narration.");
    }
  });
}
