import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { openFocusView, type FocusView } from "./focus-view.js";
import { addMenuItem, isMenuOpen } from "./frame-menu.js";
import { addWidthGrips } from "./frame-width.js";
import { addNarrationItem } from "./narrate.js";
import { addSaveItem, frameSelector, isRussian } from "./save-item.js";
import { SavedReportsPanel } from "./saved-panel.js";
import { createElement } from "react";
import { ReportAudio } from "./player.js";
import "./app.css";

const inlineVisFrame = "[data-inline-vis-frame]";
// Chat rows, plus previews that bb may mount outside the timeline.
const watched = `[data-timeline-row-id], ${frameSelector}`;
const buttonClass = "bb-local-inline-vis-expand";
const nativeClass = "bb-local-inline-vis-toolbar";
const svgNamespace = "http://www.w3.org/2000/svg";
const expandIcon = "M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5";
const collapseIcon = "M3 8h5V3m8 0v5h5M8 21v-5H3m18 0h-5v5";

/** bb's own control of a preview, "open in sidebar" or "show source", moves into the menu; the hidden original does the work. */
function addNativeItems(frame: Element, toolbar: Element, menuLabel: string) {
  const native = () => toolbar.querySelector<HTMLElement>(`:scope > :is(a, button):not(.${buttonClass})`);
  const control = native();
  if (!control) return;
  toolbar.classList.add(nativeClass);
  if (control instanceof HTMLAnchorElement) {
    addMenuItem(toolbar, {
      id: "browser",
      order: 10,
      icon: "browser",
      label: "Open in browser",
      menuLabel,
      run() {
        const link = native();
        if (link instanceof HTMLAnchorElement) window.open(link.href, "_blank", "noopener,noreferrer");
      },
    });
  }
  const isSource = control.hasAttribute("aria-pressed");
  addMenuItem(toolbar, {
    id: "native",
    order: 20,
    icon: isSource ? "code" : "sidebar",
    label: isSource ? "Show source" : "Open in sidebar",
    menuLabel,
    // Both would show up behind the full-window view.
    onOpen: (item) => item.update({
      hidden: native() === null || frame.matches(":popover-open"),
      ...(isSource ? { label: native()?.getAttribute("aria-label") ?? "Show source" } : {}),
    }),
    run: () => native()?.click(),
  });
}

export default definePluginApp((app) => {
  app.slots.messageDirective({ id: "report-audio", component: ReportAudio });
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "fixed",
    id: "saved-reports",
    title: "Saved",
    icon: "Bookmark",
    component: SavedReportsPanel,
    layout: "flush",
  });
  app.slots.experimental_messageMetadata({
    id: "saved-report-source",
    placement: "actionRow",
    component: ({ message }) => message.role === "assistant"
      ? createElement("span", { hidden: true, "data-saved-report-message-seq": message.messageSeq })
      : null,
  });
  app.contentScripts.register({
    id: "wide-html-previews",
    mount({ signal }) {
      let current: { host: HTMLElement; close: () => void } | null = null;
      const gripRemovals = new WeakMap<Element, () => void>();

      function addButtonsToFrame(frame: Element) {
        const isInlineVis = frame.matches(inlineVisFrame);
        const toolbar = frame.querySelector(isInlineVis ? ":scope > div" : "[data-report-toolbar]");
        if (!toolbar) return;
        const menuLabel = isRussian(frame) ? "Действия с отчётом" : "Report actions";
        if (isInlineVis && frame instanceof HTMLElement && !toolbar.querySelector(`.${buttonClass}, [data-inline-vis-expand]`)) {
          addExpandButton(frame, toolbar);
          addNativeItems(frame, toolbar, menuLabel);
          gripRemovals.set(frame, addWidthGrips(frame, "Drag to change the width. Double-click for the usual width."));
        }
        if (!toolbar.querySelector('[data-frame-menu-item="save"]')) {
          addSaveItem(frame, toolbar, menuLabel, signal);
          addNarrationItem(frame, toolbar, menuLabel, signal);
        }
      }

      function addExpandButton(host: HTMLElement, toolbar: Element) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = buttonClass;
        const icon = document.createElementNS(svgNamespace, "svg");
        icon.setAttribute("viewBox", "0 0 24 24");
        icon.setAttribute("aria-hidden", "true");
        const path = document.createElementNS(svgNamespace, "path");
        const label = document.createElement("span");
        icon.append(path);
        button.append(icon, label);

        let view: FocusView | null = null;
        let shrinking = false;

        function setLabel(expanded: boolean) {
          const action = expanded ? "Collapse" : "Expand";
          button.setAttribute("aria-expanded", String(expanded));
          button.setAttribute("aria-label", `${action} HTML preview`);
          label.textContent = expanded ? "Back to chat" : action;
          path.setAttribute("d", expanded ? collapseIcon : expandIcon);
        }

        function onKey(event: KeyboardEvent) {
          if (event.key !== "Escape" || isMenuOpen(host)) return;
          if (!host.isConnected) return forget();
          // bb must not act on this Escape too.
          event.preventDefault();
          event.stopPropagation();
          void collapse();
        }

        function forget() {
          window.removeEventListener("keydown", onKey, true);
          view?.dispose();
          view = null;
          shrinking = false;
          current = null;
          setLabel(false);
        }

        async function collapse() {
          const closing = view;
          if (!closing || shrinking) return;
          shrinking = true;
          await closing.collapse();
          if (view === closing) forget();
        }

        function expand() {
          current?.close();
          view = openFocusView(host);
          current = { host, close: forget };
          window.addEventListener("keydown", onKey, true);
          setLabel(true);
          button.focus({ preventScroll: true });
        }

        setLabel(false);
        button.addEventListener("click", () => {
          if (view) void collapse();
          else expand();
        });
        toolbar.append(button);
      }

      function addButtons(root: Element) {
        if (root.matches(frameSelector)) addButtonsToFrame(root);
        if (root.firstElementChild) root.querySelectorAll(frameSelector).forEach(addButtonsToFrame);
      }

      const observer = new MutationObserver((changes) => {
        if (current && !current.host.isConnected) current.close();
        for (const change of changes) {
          for (const node of change.addedNodes) {
            if (!(node instanceof HTMLElement) || !node.isConnected) continue;
            // A whole message can arrive at once, or its frame can mount later.
            if (!node.closest(watched) && !node.querySelector(watched)) continue;
            addButtons(node);
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      addButtons(document.body);

      return () => {
        observer.disconnect();
        document.querySelectorAll(inlineVisFrame).forEach((frame) => gripRemovals.get(frame)?.());
        document.querySelectorAll(`.${buttonClass}, ${inlineVisFrame} [data-frame-menu], [data-frame-menu-item="save"], [data-frame-menu-item="narrate"]`)
          .forEach((element) => element.remove());
        // Reply Forms keeps its own items; a menu left with none goes too.
        document.querySelectorAll("[data-frame-menu]:not(:has([data-frame-menu-item]))").forEach((menu) => menu.remove());
        document.querySelectorAll(`.${nativeClass}`).forEach((toolbar) => toolbar.classList.remove(nativeClass));
        current?.close();
      };
    },
  });
});
