import { reportText } from "./report.js";

// The chunk can run as a module worker. The direct export also supports
// windows whose content policy does not allow workers.
export const url = import.meta.url;
export { reportText };
if (typeof self !== "undefined" && typeof document === "undefined") {
  self.onmessage = ({ data }: MessageEvent<string>) => self.postMessage(reportText(data));
}
