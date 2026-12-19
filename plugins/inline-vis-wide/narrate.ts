import { startInput, startOutput, threadIdSchema } from "./contract.js";
import { extractText } from "./extract.js";

export const narrationClass = "bb-local-inline-vis-narrate";

export function addNarrationButton(frame: Element, toolbar: Element, signal: AbortSignal) {
  if (toolbar.querySelector(`.${narrationClass}`)) return;
  const rowId = frame.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
  const parent = threadIdSchema.safeParse(rowId?.split(":", 1)[0]);
  if (!parent.success) return;

  const button = document.createElement("button");
  button.type = "button";
  button.className = narrationClass;
  button.textContent = "Озвучить";
  const feedback = document.createElement("span");
  feedback.className = "bb-report-feedback";
  feedback.setAttribute("role", "status");
  toolbar.append(button, feedback);

  button.addEventListener("click", async () => {
    button.disabled = true;
    button.textContent = "Готовим…";
    feedback.textContent = "";
    try {
      const iframe = frame.querySelector("iframe");
      const report = iframe?.srcdoc ? await extractText(iframe.srcdoc, signal) : "";
      if (!report) throw new Error("В отчёте пока нет текста для озвучки.");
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
        throw new Error(envelope.error?.message ?? "Не удалось создать дочерний тред.");
      }
      const child = startOutput.parse(envelope.result);
      const project = child.projectId === "proj_personal" ? "" : `/projects/${encodeURIComponent(child.projectId)}`;
      const link = document.createElement("a");
      link.className = narrationClass;
      link.href = `${project}/threads/${encodeURIComponent(child.threadId)}`;
      link.textContent = "Открыть озвучку";
      button.replaceWith(link);
    } catch (error) {
      if (signal.aborted) return;
      button.disabled = false;
      button.textContent = "Озвучить";
      feedback.textContent = error instanceof Error ? error.message : "Не удалось запустить озвучку.";
    }
  });
}
