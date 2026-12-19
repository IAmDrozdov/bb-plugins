// The two plugins are installed independently. Use the same preview style for
// newly opened reports and for existing captures in the Saved panel.
const mobile = `<style data-bb-report-layout>
/* Small-screen layout for the card grids and slide decks in local HTML reports. */
@media (max-width: 700px), (pointer: coarse) and (max-width: 900px) {
  body:has(.grid, .deck, main > table) { overflow-wrap: anywhere; -webkit-text-size-adjust: 100%; }
  :where(main, .card, .slide) :where(img, video, canvas, svg) { max-width: 100%; }
  :where(main, .card, .slide) :where(pre) { max-width: 100%; overflow-x: auto; }
  .grid > * { min-width: 0; }
  .grid:is(.g2,.g3,.g4), .grid:has(> .card) { grid-template-columns: minmax(0,1fr); }
  .card > table, main > table, .slide > table { display: block; overflow-x: auto; max-width: 100%; overflow-wrap: normal; }
  main:has(.grid > .card) { padding-inline: 14px; padding-top: 16px; }
  .deck:has(> .slide) { min-height: 0; height: 100dvh; }
  .deck > .slide { padding: 18px 14px 80px; overflow-y: auto; }
  .deck > .slide > * { flex-shrink: 0; min-width: 0; }
  .deck .nav { gap: 7px; }
  .deck .nav button { width: 42px; height: 42px; }
  .deck .tabs { max-width: 100%; overflow-x: auto; }
  .deck .tabs button { min-height: 40px; }
  .deck .grid:has(> .grid) { grid-template-columns: minmax(0,1fr); }
  .deck h1, main:has(.grid > .card) h1 { font-size: clamp(24px, 7.5vw, 32px); }
  .deck h2 { font-size: clamp(20px, 6vw, 26px); }
}
</style>`;

export function mobileReport(html: string): string {
  if (html.includes("<style data-bb-report-layout>")) return html;
  const at = html.toLowerCase().lastIndexOf("</body>");
  return at < 0 ? html + mobile : html.slice(0, at) + mobile + html.slice(at);
}
