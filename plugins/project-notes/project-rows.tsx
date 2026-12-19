// Finds the project rows bb draws in its sidebar and mounts content inside them; see README.
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** The right-hand controls of each project's header, by project id. */
type Rows = ReadonlyMap<string, HTMLElement>;

function readRows(): Rows {
  const rows = new Map<string, HTMLElement>();
  for (const project of Array.from(document.querySelectorAll<HTMLElement>("[data-sidebar-project-id]"))) {
    const id = project.dataset.sidebarProjectId;
    const controls = project.querySelector<HTMLElement>('[data-sidebar="group-label"] > [data-sidebar-trailing-controls]');
    if (id !== undefined && id !== "" && controls !== null) rows.set(id, controls);
  }
  return rows;
}

const same = (a: Rows, b: Rows) => a.size === b.size && [...a].every(([id, element]) => b.get(id) === element);

export function useProjectRows(): Rows {
  const [rows, setRows] = useState<Rows>(new Map());
  useEffect(() => {
    let frame = 0;
    const sync = () => {
      frame = 0;
      const next = readRows();
      setRows((now) => (same(now, next) ? now : next));
    };
    // The host can replace an entire panel. Detect that as well as row changes,
    // without re-reading every row when an unrelated panel updates.
    const scope = '[data-sidebar-project-id]';
    const containsRow = (node: Node) =>
      node instanceof HTMLElement && (node.matches(scope) || (!!node.firstElementChild && !!node.querySelector(scope)));
    const observer = new MutationObserver((changes) => {
      if (frame !== 0) return;
      for (const change of changes) {
        if (change.target instanceof SVGElement) continue;
        if (change.target instanceof Element && change.target.closest(scope)) { frame = requestAnimationFrame(sync); break; }
        if (Array.from(change.addedNodes).some(containsRow) || Array.from(change.removedNodes).some(containsRow)) {
          frame = requestAnimationFrame(sync);
          break;
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    sync();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return rows;
}

/** Renders children in a node of our own at the start of an element bb owns. */
export function AtStart({ parent, children }: { parent: HTMLElement; children: ReactNode }) {
  const [host] = useState(() => {
    const element = document.createElement("span");
    element.style.display = "contents";
    return element;
  });
  useLayoutEffect(() => {
    parent.prepend(host);
    return () => host.remove();
  }, [parent, host]);
  return createPortal(children, host);
}
