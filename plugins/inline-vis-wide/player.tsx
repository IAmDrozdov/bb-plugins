import type { PluginMessageDirectiveProps } from "@get-bb/plugin-sdk/app";
import { NARRATION_FILE, threadIdSchema } from "./contract.js";

export function ReportAudio({ attributes, message }: PluginMessageDirectiveProps) {
  const thread = threadIdSchema.safeParse(message.threadId);
  if (!thread.success || attributes.file !== NARRATION_FILE) {
    return <p role="alert">Аудиофайл отчёта недоступен.</p>;
  }
  const url = `/api/v1/threads/${encodeURIComponent(thread.data)}/thread-storage/files/${NARRATION_FILE}`;
  return (
    <div className="bb-report-player">
      <audio controls preload="metadata" src={url} aria-label="Озвучка отчёта" />
      <a href={url} download={NARRATION_FILE}>Скачать аудио</a>
    </div>
  );
}
