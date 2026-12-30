import { extractText } from "./extract.js";
import { threadIdSchema } from "./contract.js";
import { addMenuItem, type MenuItem } from "./frame-menu.js";
import { callRpc } from "./rpc.js";
import { findSavedOutput, SAVED_REPORT_CHANGE, saveReportInput, saveReportOutput, type SavedVersion } from "./saved-contract.js";

export const frameSelector = "[data-inline-vis-frame], [data-report-frame]";

export const isRussian = (frame: Element) => frame.hasAttribute("data-report-frame") && navigator.language.toLowerCase().startsWith("ru");

const english = {
  save: "Save",
  saveNew: "Save new version",
  remove: "Remove from saved",
  where: "Keeps this version in the Saved tab",
  saved: (version: number) => `Version ${version} is in the Saved tab`,
  busy: "One moment…",
  loading: "Wait for the report to finish loading.",
  saveFailed: "Could not save this report.",
  removeFailed: "Could not remove this report.",
};
const russian: typeof english = {
  save: "Сохранить",
  saveNew: "Сохранить новую версию",
  remove: "Убрать из сохранённых",
  where: "Эта версия останется во вкладке Saved",
  saved: (version) => `Версия ${version} во вкладке Saved`,
  busy: "Секунду…",
  loading: "Дождитесь загрузки отчёта.",
  saveFailed: "Не удалось сохранить отчёт.",
  removeFailed: "Не удалось убрать отчёт.",
};

/** The page without what reply-forms adds to one with videos, so the same page is the same version with and without it. */
function withoutVideoScript(html: string): string {
  const start = html.indexOf("<style data-bb-videos>");
  const end = start === -1 ? -1 : html.indexOf("</script>", html.indexOf("<script data-bb-videos>", start));
  return end === -1 ? html : html.slice(0, start) + html.slice(end + "</script>".length);
}

/** One item that saves the version on screen and takes it back: a second click undoes a misclick. */
export function addSaveItem(frame: Element, toolbar: Element, menuLabel: string, signal: AbortSignal) {
  const row = frame.closest<HTMLElement>("[data-timeline-row-id]");
  const rowId = row?.dataset.timelineRowId;
  const thread = threadIdSchema.safeParse(rowId?.split(":", 1)[0]);
  if (!row || !rowId || !thread.success) return;
  const threadId = thread.data;
  const t = isRussian(frame) ? russian : english;
  let saved: SavedVersion | null = null;
  let older = false;
  let busy = false;
  let lookup = 0;

  const page = () => {
    const html = frame.querySelector("iframe")?.srcdoc ?? "";
    // A report needs that script to find its videos, bb's own page does not.
    return frame.hasAttribute("data-report-frame") ? html : withoutVideoScript(html);
  };
  function sourceKey() {
    const path = frame.querySelector("[data-report-toolbar]")
      ? frame.querySelector<HTMLElement>("span[title]")?.title
      : frame.querySelector<HTMLAnchorElement>('a[aria-label^="Open "][aria-label$=" in sidebar"]')?.getAttribute("href");
    return path ? `file:${path}` : `message:${rowId}:${Array.from(row!.querySelectorAll(frameSelector)).indexOf(frame)}`;
  }
  function show(item: MenuItem) {
    item.update({
      label: saved ? t.remove : older ? t.saveNew : t.save,
      hint: saved ? t.saved(saved.version) : t.where,
      on: saved !== null,
      disabled: false,
    });
  }
  const changed = () => window.dispatchEvent(new CustomEvent(SAVED_REPORT_CHANGE, { detail: threadId }));

  async function save() {
    const html = page();
    if (!html) throw new Error(t.loading);
    const frameTitle = frame.querySelector("iframe")!.title.replace(/^inline-vis:?\s*/i, "").trim();
    const heading = frameTitle || (await extractText(html, signal)).split("\n", 1)[0]?.trim();
    const source = Array.from(row!.querySelectorAll<HTMLElement>("[data-saved-report-message-seq]"))
      .find((marker) => marker.closest("[data-timeline-row-id]") === row);
    const rawSeq = source?.dataset.savedReportMessageSeq;
    const input = saveReportInput.parse({
      threadId,
      sourceKey: sourceKey(),
      title: heading?.slice(0, 240) || "HTML report",
      messageSeq: rawSeq ? Number(rawSeq) : null,
      html,
    });
    saved = saveReportOutput.parse(await callRpc("save", input, signal, t.saveFailed)).version;
  }

  async function find(item: MenuItem) {
    // A save or a removal in progress shows its own result.
    if (busy) return;
    const mine = ++lookup;
    const html = page();
    item.update({ disabled: true });
    try {
      const found = findSavedOutput.parse(
        html ? await callRpc("find_saved", { threadId, sourceKey: sourceKey(), html }, signal, "") : { version: null, older: false },
      );
      if (mine === lookup) ({ version: saved, older } = found);
    } catch {
      if (mine === lookup) saved = null;
    } finally {
      if (mine === lookup && !signal.aborted) show(item);
    }
  }

  async function toggle(item: MenuItem) {
    lookup++;
    busy = true;
    const taking = saved;
    item.update({ hint: t.busy, disabled: true });
    try {
      if (taking) {
        await callRpc("remove_saved", { threadId, id: taking.id }, signal, t.removeFailed);
        saved = null;
        older = taking.version > 1;
      } else await save();
      changed();
    } catch (error) {
      if (signal.aborted) return;
      item.notify(error instanceof Error && error.message ? error.message : taking ? t.removeFailed : t.saveFailed);
    } finally {
      busy = false;
    }
    show(item);
  }

  return addMenuItem(toolbar, {
    id: "save",
    order: 40,
    icon: "bookmark",
    label: t.save,
    hint: t.where,
    menuLabel,
    stay: true,
    onOpen: (item) => void find(item),
    run: (item) => void toggle(item),
  });
}
