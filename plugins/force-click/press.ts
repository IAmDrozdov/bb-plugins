// Remembers which thread row is held down, and opens its menu when the press gets harder.

/** bb's own markup: the box of a row, and the link that covers it. A section of the list is such a box too, around its rows. */
const ROW = "[data-sidebar-rename-row]";
const LINK = "a[data-sidebar-thread-id]";
/** Controls of a row keep their own press. */
const CONTROLS = "button, input, textarea, [contenteditable]";
/** Further than this the press is a drag. */
const DRAG_PX = 4;
/** The word from the trackpad can come after a very quick press ended. */
const LATE_MS = 300;

interface Press {
  threadId: string;
  pointerId: number;
  x: number;
  y: number;
  releasedAt: number | null;
}

function threadAt(target: EventTarget | null): string | null {
  if (!(target instanceof Element) || target.closest(CONTROLS) !== null) return null;
  const row = target.closest(ROW);
  const link = row?.querySelector<HTMLElement>(LINK);
  return link?.closest(ROW) === row ? (link?.dataset.sidebarThreadId ?? null) : null;
}

export function watchPresses(): { force: () => void; stop: () => void } {
  let press: Press | null = null;
  /** The rest of a press that already opened a menu: its release must not open the thread or choose an item. */
  let spent = false;

  const swallow = (event: Event) => {
    if (!spent) return;
    event.stopImmediatePropagation();
    if (event.type === "click") {
      event.preventDefault();
      spent = false;
    }
  };
  const onMove = (event: PointerEvent) => {
    if (press !== null && Math.hypot(event.clientX - press.x, event.clientY - press.y) > DRAG_PX) forget();
  };
  const forget = () => {
    press = null;
    window.removeEventListener("pointermove", onMove, true);
  };
  const onDown = (event: PointerEvent) => {
    forget();
    spent = false;
    // With Control held the click is already a right click.
    if (event.button !== 0 || event.ctrlKey || event.pointerType !== "mouse") return;
    const threadId = threadAt(event.target);
    if (threadId === null) return;
    press = { threadId, pointerId: event.pointerId, x: event.clientX, y: event.clientY, releasedAt: null };
    window.addEventListener("pointermove", onMove, true);
  };
  const onUp = (event: PointerEvent) => {
    if (press !== null) press.releasedAt = performance.now();
    window.removeEventListener("pointermove", onMove, true);
    swallow(event);
    // The click follows its release at once, or never.
    if (spent) window.setTimeout(() => (spent = false), 0);
  };

  window.addEventListener("pointerdown", onDown, true);
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", forget, true);
  window.addEventListener("mouseup", swallow, true);
  window.addEventListener("click", swallow, true);

  return {
    force() {
      const now = press;
      forget();
      if (now === null || (now.releasedAt !== null && performance.now() - now.releasedAt > LATE_MS)) return;
      // The row is found again: bb may have drawn the list anew since the press began.
      const target = document.elementFromPoint(now.x, now.y);
      if (target === null || threadAt(target) !== now.threadId) return;
      const at = { bubbles: true, cancelable: true, clientX: now.x, clientY: now.y };
      if (now.releasedAt === null) {
        // Otherwise bb still waits to drag this row: to another window half by pointer events, within the list by mouse events.
        target.dispatchEvent(new PointerEvent("pointercancel", { ...at, pointerId: now.pointerId, pointerType: "mouse", isPrimary: true }));
        target.dispatchEvent(new MouseEvent("mouseup", at));
        spent = true;
      }
      target.dispatchEvent(new MouseEvent("contextmenu", { ...at, button: 2 }));
    },
    stop() {
      forget();
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", forget, true);
      window.removeEventListener("mouseup", swallow, true);
      window.removeEventListener("click", swallow, true);
    },
  };
}
