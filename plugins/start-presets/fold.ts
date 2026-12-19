// A click anywhere on a group header folds or opens the group.
import { useEffect } from "react";

export function useFoldOnClick(): void {
  useEffect(() => {
    // bb swallows the click that ends a drag before it gets here. A double click folds twice, so only the rename is left.
    const click = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target === null || target.closest("button, a, input") !== null) return;
      target.closest('[data-sidebar="group-label"]')?.querySelector<HTMLButtonElement>(":scope > span:first-child > button[aria-expanded]")?.click();
    };
    document.addEventListener("click", click);
    return () => document.removeEventListener("click", click);
  }, []);
}
