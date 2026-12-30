import type { PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import { NARRATION_FILE, threadIdSchema } from "./contract.js";

/** The page of the narration is not known here, so the browser's language decides. */
const ru = () => navigator.language.toLowerCase().startsWith("ru");

export function ReportAudio({ attributes, message }: PluginMessageDirectiveProps) {
  const thread = threadIdSchema.safeParse(message.threadId);
  if (!thread.success || attributes.file !== NARRATION_FILE) {
    return <p role="alert">{ru() ? "Аудиофайл отчёта недоступен." : "The report's audio file is not available."}</p>;
  }
  const url = `/api/v1/threads/${encodeURIComponent(thread.data)}/thread-storage/files/${NARRATION_FILE}`;
  return (
    <div className="bb-report-player">
      <audio controls preload="metadata" src={url} aria-label={ru() ? "Озвучка отчёта" : "Report narration"} />
      <a href={url} download={NARRATION_FILE}>{ru() ? "Скачать аудио" : "Download audio"}</a>
    </div>
  );
}
