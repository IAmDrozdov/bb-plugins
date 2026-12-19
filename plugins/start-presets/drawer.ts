// On a phone the sidebar drawer covers the whole screen; see the CSS in sidebar.tsx.
import { useEffect } from "react";

// bb moves the chat by a drawer width it computes itself (86% of the screen, at most 360px).
const bbDrawerWidth = () => Math.min(window.innerWidth * 0.86, 360);

const isDrawerPart = (node: Node): node is HTMLElement =>
  node instanceof HTMLElement && (node.dataset.sidebar === "inset" || node.hasAttribute("data-sidebar-mobile-backdrop"));

/** Scales bb's drag and open/close offsets of the chat to the full-width drawer. */
export function useFullWidthDrawer(): void {
  useEffect(() => {
    const phone = window.matchMedia("(max-width: 767px)");
    const written = new WeakMap<HTMLElement, string>();
    const observer = new MutationObserver((changes) => {
      if (!phone.matches) return;
      for (const { target } of changes) {
        if (!isDrawerPart(target)) continue;
        const now = target.style.translate;
        if (!now.endsWith("px") || written.get(target) === now) continue;
        const next = `${(parseFloat(now) * window.innerWidth) / bbDrawerWidth()}px`;
        target.style.translate = next;
        written.set(target, target.style.translate);
      }
    });
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, []);
}
