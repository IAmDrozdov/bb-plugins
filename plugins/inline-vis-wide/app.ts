import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { openFocusView, type FocusView } from "./focus-view.js";
import { addNarrationButton, narrationClass } from "./narrate.js";
import { addSaveButton, frameSelector, resetSaveButton, saveClass } from "./save-button.js";
import { SavedReportsPanel } from "./saved-panel.js";
import { createElement } from "react";
import { ReportAudio } from "./player.js";
import "./app.css";

const inlineVisFrame = "[data-inline-vis-frame]";
// Chat rows, plus previews that bb may mount outside the timeline.
const watched = `[data-timeline-row-id], ${frameSelector}`;
const buttonClass = "bb-local-inline-vis-expand";
const svgNamespace = "http://www.w3.org/2000/svg";
const expandIcon = "M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5";
const collapseIcon = "M3 8h5V3m8 0v5h5M8 21v-5H3m18 0h-5v5";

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

      function addButtonsToFrame(frame: Element) {
        const isInlineVis = frame.matches(inlineVisFrame);
        const toolbar = frame.querySelector(isInlineVis ? ":scope > div" : "[data-report-toolbar]");
        if (!toolbar) return;
        addNarrationButton(frame, toolbar, signal);
        addSaveButton(frame, toolbar, signal);
        if (!isInlineVis || !(frame instanceof HTMLElement) || toolbar.querySelector(`.${buttonClass}, [data-inline-vis-expand]`)) {
          return;
        }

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

        const host = frame;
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
          if (event.key !== "Escape" || host.querySelector(".bb-report-more[open]")) return;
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
          if (change.type === "attributes" && change.target instanceof HTMLIFrameElement) {
            const frame = change.target.closest(frameSelector);
            if (frame) resetSaveButton(frame);
          }
          for (const node of change.addedNodes) {
            if (!(node instanceof HTMLElement) || !node.isConnected) continue;
            // A whole message can arrive at once, or its frame can mount later.
            if (!node.closest(watched) && !node.querySelector(watched)) continue;
            if (node instanceof HTMLIFrameElement) {
              const frame = node.closest(frameSelector);
              if (frame) resetSaveButton(frame);
            }
            addButtons(node);
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["srcdoc"] });
      addButtons(document.body);

      function dismiss(event: Event) {
        if (event instanceof KeyboardEvent && event.key !== "Escape") return;
        for (const menu of document.querySelectorAll<HTMLDetailsElement>(".bb-report-more[open]")) {
          if (!(event instanceof KeyboardEvent) && event.target instanceof Node && menu.contains(event.target)) continue;
          menu.open = false;
          if (event instanceof KeyboardEvent) {
            menu.querySelector("summary")?.focus();
            event.preventDefault();
            event.stopPropagation();
          }
        }
      }
      document.addEventListener("pointerdown", dismiss, { capture: true, signal });
      document.addEventListener("keydown", dismiss, { capture: true, signal });

      return () => {
        observer.disconnect();
        document.querySelectorAll(`.${buttonClass}, .${narrationClass}, .${saveClass}, .bb-report-more, .bb-report-feedback, .bb-save-report-status`).forEach((button) => button.remove());
        current?.close();
      };
    },
  });
});
