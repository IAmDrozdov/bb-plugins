import { convert } from "html-to-text";
import { REPORT_LIMIT } from "./contract.js";

export function reportText(html: string): string {
  const text = convert(html, {
    wordwrap: false,
    limits: { maxInputLength: 20 * 1024 * 1024, maxDepth: 80 },
    selectors: [
      { selector: "head", format: "skip" },
      { selector: "nav", format: "skip" },
      { selector: "style", format: "skip" },
      { selector: "script", format: "skip" },
      // Text the reader cannot see on the page must not reach the narrator.
      { selector: "[hidden]", format: "skip" },
      { selector: '[style*="display:none"]', format: "skip" },
      { selector: '[style*="display: none"]', format: "skip" },
      { selector: "a", options: { ignoreHref: true } },
      { selector: "img", format: "skip" },
      { selector: "table", format: "dataTable", options: { uppercaseHeaderCells: false } },
    ],
  }).trim();
  if (text.length <= REPORT_LIMIT) return text;
  const notice = "\n\n[A part of this long report is left out.]\n\n";
  const room = REPORT_LIMIT - notice.length;
  const start = Math.floor(room * 0.75);
  return text.slice(0, start) + notice + text.slice(-(room - start));
}
