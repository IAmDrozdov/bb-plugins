import { extractText } from "./extract.js";
import { threadIdSchema } from "./contract.js";
import { SAVED_REPORT_CHANGE, saveReportInput, saveReportOutput } from "./saved-contract.js";

export const saveClass = "bb-save-report";
export const frameSelector = "[data-inline-vis-frame], [data-report-frame]";

const russian = (frame: Element) => frame.hasAttribute("data-report-frame") && navigator.language.toLowerCase().startsWith("ru");
const saveLabel = (frame: Element) => russian(frame) ? "Сохранить" : "Save";

export function addSaveButton(frame: Element, toolbar: Element, signal: AbortSignal) {
  if (toolbar.querySelector(`.${saveClass}`)) return;
  const row = frame.closest<HTMLElement>("[data-timeline-row-id]");
  const rowId = row?.dataset.timelineRowId;
  const thread = threadIdSchema.safeParse(rowId?.split(":", 1)[0]);
  if (!row || !rowId || !thread.success) return;

  const button = document.createElement("button");
  button.type = "button";
  button.className = saveClass;
  button.textContent = saveLabel(frame);
  const feedback = document.createElement("span");
  feedback.className = "bb-save-report-status";
  feedback.setAttribute("role", "status");
  toolbar.append(button, feedback);

  button.addEventListener("click", async () => {
    button.disabled = true;
    button.textContent = russian(frame) ? "Сохраняем…" : "Saving…";
    feedback.textContent = "";
    try {
      const iframe = frame.querySelector("iframe");
      const html = iframe?.srcdoc;
      if (!iframe || !html) throw new Error(russian(frame) ? "Дождитесь загрузки отчёта." : "Wait for the report to finish loading.");
      const path = frame.querySelector("[data-report-toolbar]")
        ? frame.querySelector<HTMLElement>("span[title]")?.title
        : frame.querySelector<HTMLAnchorElement>('a[aria-label^="Open "][aria-label$=" in sidebar"]')?.getAttribute("href");
      const index = Array.from(row.querySelectorAll(frameSelector)).indexOf(frame);
      const sourceKey = path ? `file:${path}` : `message:${rowId}:${index}`;
      const frameTitle = iframe.title.replace(/^inline-vis:?\s*/i, "").trim();
      const heading = frameTitle || (await extractText(html, signal)).split("\n", 1)[0]?.trim();
      const source = Array.from(row.querySelectorAll<HTMLElement>("[data-saved-report-message-seq]"))
        .find((marker) => marker.closest("[data-timeline-row-id]") === row);
      const rawSeq = source?.dataset.savedReportMessageSeq;
      const request = saveReportInput.parse({
        threadId: thread.data,
        sourceKey,
        title: heading?.slice(0, 240) || "HTML report",
        messageSeq: rawSeq ? Number(rawSeq) : null,
        html,
      });
      const response = await fetch("/api/v1/plugins/inline-vis-wide/rpc/save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
        signal,
      });
      const envelope = await response.json();
      if (!response.ok || envelope.ok !== true) {
        throw new Error(envelope.error?.message ?? (russian(frame) ? "Не удалось сохранить отчёт." : "Could not save this report."));
      }
      const { version } = saveReportOutput.parse(envelope.result);
      window.dispatchEvent(new CustomEvent(SAVED_REPORT_CHANGE, { detail: thread.data }));
      button.textContent = frame.querySelector("iframe")?.srcdoc === html ? (russian(frame) ? "✓ Сохранено" : "✓ Saved") : saveLabel(frame);
      button.title = russian(frame) ? `Версия ${version.version} сохранена. Нажмите для сохранения новой версии.` : `Version ${version.version} saved. Click to save the current preview.`;
    } catch (error) {
      if (signal.aborted) return;
      button.textContent = saveLabel(frame);
      feedback.textContent = error instanceof Error ? error.message : (russian(frame) ? "Не удалось сохранить отчёт." : "Could not save this report.");
    } finally {
      button.disabled = false;
    }
  });
}

export function resetSaveButton(frame: Element) {
  const button = frame.querySelector<HTMLButtonElement>(`.${saveClass}`);
  if (button && !button.disabled) {
    button.textContent = saveLabel(frame);
    button.removeAttribute("title");
  }
}
