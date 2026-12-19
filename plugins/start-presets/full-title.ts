// The native tooltip with the full name on a thread row whose name is cut off; see README.md.
import { useEffect } from "react";

const LINK = "a[data-sidebar-thread-id]";

/** Text spans with no box of their own report a zero clientWidth. */
const isCut = (element: Element): boolean => element.clientWidth > 0 && element.scrollWidth > element.clientWidth;

export function useFullTitle(): void {
  useEffect(() => {
    // bb's row link covers the name, so the title bb puts on the name itself never shows.
    const over = (event: PointerEvent) => {
      const link = event.target instanceof Element ? event.target.closest<HTMLElement>(LINK) : null;
      if (link === null) return;
      const name = link.parentElement?.querySelector<HTMLElement>(".bb-thread-title") ?? null;
      if (name !== null && [name, ...Array.from(name.querySelectorAll("*"))].some(isCut)) link.title = name.title || (name.textContent ?? "");
      else link.removeAttribute("title");
    };
    document.addEventListener("pointerover", over);
    return () => {
      document.removeEventListener("pointerover", over);
      for (const link of Array.from(document.querySelectorAll(`${LINK}[title]`))) link.removeAttribute("title");
    };
  }, []);
}
