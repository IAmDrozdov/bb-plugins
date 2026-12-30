// The ••• menu of a chat document. Two plugins put actions in it and either can be installed alone,
// so the first one to add an item creates the menu. Same file in reply-forms/lib and inline-vis-wide.
import "./frame-menu.css";

const ICONS = {
  browser: "M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
  sidebar: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM15 3v18",
  code: "m16 18 6-6-6-6M8 6l-6 6 6 6",
  reload: "M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5",
  bookmark: "m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z",
  cast: "M3 8V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6M3 12a8 8 0 0 1 8 8M3 16a4 4 0 0 1 4 4M3 20h.01",
  speaker: "M11 5 6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14",
  more: "M5 12h.01M12 12h.01M19 12h.01",
};

export type MenuItemState = {
  label?: string;
  hint?: string;
  /** Fills the icon: the action is on, and a click turns it off. */
  on?: boolean;
  disabled?: boolean;
  hidden?: boolean;
};

export type MenuItem = {
  update: (state: MenuItemState) => void;
  /** Text under the items, for an error. An empty string folds it. */
  notify: (text: string) => void;
  close: () => void;
  remove: () => void;
};

export type MenuItemOptions = {
  id: string;
  /** Smaller comes first, whichever plugin adds it. */
  order: number;
  icon: keyof typeof ICONS;
  label: string;
  hint?: string;
  /** Names the menu button if this item creates the menu. */
  menuLabel: string;
  /** Keeps the menu open after the click, to show the result in place. */
  stay?: boolean;
  run: (item: MenuItem) => void;
  /** Called every time the menu opens. */
  onOpen?: (item: MenuItem) => void;
};

function icon(name: keyof typeof ICONS): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

const enabledItems = (panel: Element) =>
  Array.from(panel.querySelectorAll<HTMLButtonElement>("[data-frame-menu-item]:not(:disabled, [hidden])"));

/** Escape belongs to an open menu or list of TVs first, then to the full-window view. */
export function isMenuOpen(frame: Element): boolean {
  return frame.querySelector(":is([data-frame-menu-panel], [data-cast-menu]):popover-open") !== null;
}

function createMenu(toolbar: Element, label: string): HTMLElement {
  const menu = document.createElement("span");
  menu.setAttribute("data-frame-menu", "");
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.setAttribute("aria-label", label);
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.append(icon("more"));
  const panel = document.createElement("div");
  panel.setAttribute("data-frame-menu-panel", "");
  panel.setAttribute("role", "menu");
  panel.setAttribute("aria-label", label);
  panel.popover = "auto";
  const status = document.createElement("div");
  status.setAttribute("data-frame-menu-status", "");
  status.setAttribute("role", "status");
  status.append(document.createElement("span"));
  panel.append(status);
  // The browser pairs them, so a second click on the button closes the menu.
  trigger.popoverTargetElement = panel;
  menu.append(trigger, panel);
  toolbar.append(menu);

  const hide = () => {
    if (panel.isConnected && panel.matches(":popover-open")) panel.hidePopover();
    else release();
  };
  function onKey(event: KeyboardEvent) {
    // A panel removed with its message closes without an event.
    if (!panel.isConnected) return release();
    if (event.key === "Tab") return hide();
    const items = enabledItems(panel);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = {
      ArrowDown: (at + 1) % items.length,
      ArrowUp: (at <= 0 ? items.length : at) - 1,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next === undefined && event.key !== "Escape") return;
    // bb and the page behind must not act on these keys too.
    event.preventDefault();
    event.stopImmediatePropagation();
    if (next !== undefined) return items[next]?.focus();
    hide();
    trigger.focus({ preventScroll: true });
  }
  function place() {
    const rect = trigger.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    const up = below < 280 && rect.top > below;
    panel.style.right = `${Math.max(8, window.innerWidth - rect.right)}px`;
    panel.style.top = up ? "auto" : `${rect.bottom + 6}px`;
    panel.style.bottom = up ? `${window.innerHeight - rect.top + 6}px` : "auto";
    panel.toggleAttribute("data-up", up);
    // In the chat the button can slide under the header while still inside the window.
    const chat = trigger.closest(":popover-open") ? null : trigger.closest("[data-page-scroll-viewport]")?.getBoundingClientRect();
    return rect.bottom > (chat?.top ?? 0) && rect.top < (chat?.bottom ?? window.innerHeight);
  }
  // The chat scrolls by itself while a reply is written: the menu follows its button until it leaves the screen.
  function onScroll(event: Event) {
    if (event.target instanceof Node && panel.contains(event.target)) return;
    if (!panel.isConnected || !place()) hide();
  }
  function release() {
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", hide);
    window.removeEventListener("blur", hide);
  }

  panel.addEventListener("beforetoggle", (event) => {
    const open = (event as ToggleEvent).newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (!open) return release();
    place();
    // An error that came while the menu was closed waits for the next open.
    if (!status.hasAttribute("data-unseen")) status.removeAttribute("data-shown");
    status.removeAttribute("data-unseen");
    panel.querySelectorAll("[data-frame-menu-item]").forEach((item) => item.dispatchEvent(new Event("frame-menu-open")));
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", hide);
    // A click inside the document's own frame reaches this page only as a lost focus.
    window.addEventListener("blur", hide);
  });
  panel.addEventListener("toggle", (event) => {
    if ((event as ToggleEvent).newState === "open") enabledItems(panel)[0]?.focus({ preventScroll: true });
  });
  return menu;
}

export function addMenuItem(toolbar: Element, options: MenuItemOptions): MenuItem {
  const menu = toolbar.querySelector<HTMLElement>("[data-frame-menu]") ?? createMenu(toolbar, options.menuLabel);
  const panel = menu.querySelector<HTMLElement>("[data-frame-menu-panel]")!;
  const status = panel.querySelector<HTMLElement>("[data-frame-menu-status]")!;

  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("role", "menuitem");
  button.setAttribute("data-frame-menu-item", options.id);
  button.dataset.order = String(options.order);
  const text = document.createElement("span");
  const label = document.createElement("span");
  const hint = document.createElement("small");
  text.append(label, hint);
  button.append(icon(options.icon), text);

  const item: MenuItem = {
    update(state) {
      if (state.label !== undefined) label.textContent = state.label;
      if (state.hint !== undefined) hint.textContent = state.hint;
      if (state.on !== undefined) button.toggleAttribute("data-on", state.on);
      if (state.disabled !== undefined) button.disabled = state.disabled;
      if (state.hidden !== undefined) button.hidden = state.hidden;
    },
    notify(message) {
      // The text stays while the line folds.
      if (message !== "") status.firstElementChild!.textContent = message;
      status.toggleAttribute("data-shown", message !== "");
      status.toggleAttribute("data-unseen", message !== "" && !panel.matches(":popover-open"));
    },
    close() {
      if (panel.isConnected && panel.matches(":popover-open")) panel.hidePopover();
    },
    remove() {
      button.remove();
      if (!panel.querySelector("[data-frame-menu-item]")) menu.remove();
    },
  };
  item.update({ label: options.label, hint: options.hint ?? "" });
  button.addEventListener("frame-menu-open", () => options.onOpen?.(item));
  button.addEventListener("click", () => {
    item.notify("");
    if (!options.stay) item.close();
    options.run(item);
  });
  const after = Array.from(panel.querySelectorAll<HTMLElement>("[data-frame-menu-item]"))
    .find((other) => Number(other.dataset.order) > options.order);
  panel.insertBefore(button, after ?? status);
  return item;
}
