// Defer the HTML parser until the reader asks for narration or a missing title.
export async function extractText(html: string, signal: AbortSignal): Promise<string> {
  const { url, reportText } = await import("./report-worker.js");
  signal.throwIfAborted();
  if (html.length < 128 * 1024 || typeof Worker === "undefined") return reportText(html);

  try {
    const worker = new Worker(url, { type: "module", name: "Report text" });
    let abort: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<string>((resolve, reject) => {
        // A worker that never answers falls back to the main thread.
        timer = setTimeout(() => reject(new Error("Report text worker timed out.")), 10_000);
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        worker.onmessage = (event: MessageEvent<string>) => resolve(event.data);
        worker.onmessageerror = reject;
        worker.onerror = (event) => {
          event.preventDefault();
          reject(new Error(event.message));
        };
        worker.postMessage(html);
      });
    } finally {
      clearTimeout(timer);
      if (abort) signal.removeEventListener("abort", abort);
      worker.terminate();
    }
  } catch {
    signal.throwIfAborted();
    return reportText(html);
  }
}
