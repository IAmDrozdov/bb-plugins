// The chevron after a thread's title in bb's row, for a thread bb gives none.
// A plain DOM node: its events have to stop before bb's React root sees them.
import type { Strings } from "./strings";

const SVG = "http://www.w3.org/2000/svg";
const SWALLOWED = ["pointerdown", "mousedown", "touchstart", "keydown", "dblclick"];

export function placeFold(row: HTMLElement, onToggle: () => void) {
  const title = row.querySelector(".bb-thread-title")?.parentElement;
  if (!title?.parentElement) return null;
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("data-bbt-fold", "");
  const icon = document.createElementNS(SVG, "svg");
  for (const [name, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) {
    icon.setAttribute(name, value);
  }
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", "m9 18 6-6-6-6");
  icon.append(path);
  button.append(icon);
  for (const type of SWALLOWED) button.addEventListener(type, (event) => event.stopPropagation());
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    onToggle();
  });
  title.setAttribute("data-bbt-title", "");
  title.parentElement.append(button);
  return {
    update(folded: boolean, t: Strings) {
      button.setAttribute("aria-expanded", String(!folded));
      button.setAttribute("aria-label", folded ? t.showRows : t.hideRows);
      // bb's own rule for its chevron: always there when folded, otherwise only on a hovered or focused row.
      button.className = folded ? "" : "bb-sidebar-hover-actions bb-sidebar-hover-actions-collapse";
      if (folded) button.removeAttribute("data-sidebar-hover-actions-mobile");
      else button.setAttribute("data-sidebar-hover-actions-mobile", "always");
    },
    remove() {
      title.removeAttribute("data-bbt-title");
      button.remove();
    },
  };
}
