// The whole composer of a chat in one line: the "AI" button, `+`, the microphone and Send stand at the end of the text, the
// row under the field is gone. The button opens what the user still changes (ai-button.tsx).

/** On <html> while the setting is on and a chat's composer has the button. */
export const ONE_LINE = "data-composer-one-line";

const COMPOSER = `html[${ONE_LINE}] [data-app-composer-role="primary"] [data-follow-up-composer]`;
/** bb's own one-line form (a phone without the keyboard, a folded field) stays as it is. */
const OPEN = `${COMPOSER} [data-promptbox]:not([data-promptbox-compact])`;
const MOVE = "350ms cubic-bezier(0.32, 0.72, 0, 1)";

export const ONE_LINE_CSS = `
${COMPOSER} [data-follow-up-composer-footer] { display: none; }
${OPEN} [data-promptbox-main] {
  display: grid; grid-template: auto auto auto 0fr / minmax(0, 1fr) auto auto auto; align-items: end;
  padding-inline-end: 8px; transition: opacity 180ms, grid-template-rows ${MOVE};
}
${OPEN} [data-promptbox-main] > [data-promptbox-expanded-only] { grid-area: 1 / 1 / 2 / -1; }
${OPEN} [data-promptbox-input-region] { grid-area: 2 / 1; min-width: 0; }
${OPEN} [data-promptbox-editor-scroll] { min-height: 48px !important; padding: 13px 6px 13px 16px; }
/* The fold button stays in the page: composer-fold presses it. */
${OPEN} [data-promptbox-input-region] > [data-promptbox-standard-actions] { display: none; }
${OPEN} [data-promptbox-action-row] { display: contents; }
${OPEN} .composer-ai { grid-area: 2 / 2; height: 48px; }
${OPEN} [data-promptbox-action-row] > [data-promptbox-standard-actions] {
  grid-area: 2 / 3; flex: none; flex-wrap: nowrap; gap: 4px; height: 48px; min-width: max-content; translate: none;
}
${OPEN} [data-promptbox-action-row] > [data-promptbox-standard-actions]:last-child { grid-column: 4; }
${OPEN} [data-promptbox-standard-actions] > [aria-label="Prompt actions"] { margin: 0; }
/* bb redraws the microphone when the field opens, and its width would run in and push the other buttons. */
${COMPOSER} [aria-label="Start voice input"] { transition-property: color, background-color, opacity; }
/* Still there for bb's shortcut, which opens the list over the text. */
${OPEN} [data-promptbox-action-row] button[aria-label^="Provider, model"] { position: absolute; inset: auto auto 8px 12px; visibility: hidden; }
/* Recording takes a line of its own under the draft. */
${OPEN}[data-promptbox-voice-active] [data-promptbox-main] { grid-template-rows: auto auto auto 1fr; }
${OPEN} [data-promptbox-voice-controls] { grid-area: 4 / 1 / 5 / -1; position: relative; min-height: 0; overflow: hidden; }
/* A sliver of a split window: the buttons would leave no room for the text. Out of focus bb shows a line of its own there. */
@container promptbox (max-width: 320px) {
  ${OPEN}:not([data-promptbox-collapsed]) [data-promptbox-input-region] { grid-column: 1 / -1; }
  ${OPEN}:not([data-promptbox-collapsed]) [data-promptbox-action-row] > :is([data-promptbox-standard-actions], .composer-ai) { grid-row: 3; height: 40px; padding-block-end: 8px; }
}
@media (pointer: coarse) {
  ${OPEN} [data-promptbox-main] { padding-inline-end: 4px; }
  ${OPEN} [data-promptbox-editor-scroll] { padding-block: 10.4px; }
}
/* Typing on a phone: the text needs the room. The button is back when the keyboard goes. */
@container promptbox (max-width: 430px) {
  @media (pointer: coarse) { ${OPEN}:not([data-promptbox-collapsed]) .composer-ai { display: none; } }
}
@media (prefers-reduced-motion: reduce) { ${OPEN} [data-promptbox-main] { transition: none; } }
`;

/** The chat an element of its header rows belongs to: a split window has several. */
export function chatOf(row: Element): Element | null {
  for (let node = row.parentElement; node !== null; node = node.parentElement) {
    if (node.querySelector("[data-thread-window]") !== null) return node;
  }
  return null;
}

/** The composer of a chat and its row of buttons. Null when there is none (an archived chat) or bb changed it. */
export function composerPlaces(chat: Element | null): { composer: Element; buttons: Element } | null {
  const composer = chat?.querySelector('[data-app-composer-role="primary"] [data-follow-up-composer]');
  const buttons = composer?.querySelector("[data-promptbox-action-row]");
  return composer && buttons ? { composer, buttons } : null;
}

const PLUS = '[data-promptbox-standard-actions] > [aria-label="Prompt actions"]';
const FRAMES = 20;

/** Opens bb's `+` menu from a folded field, where bb has no such button: the field opens first, then bb's own button is pressed. */
export function openPlusMenu(composer: Element): void {
  // bb opens the field for a focus inside it. The form is no text field, so a phone shows no keyboard.
  composer.querySelector("[data-promptbox]")?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  let left = FRAMES;
  const press = () => {
    const plus = composer.querySelector<HTMLElement>(PLUS);
    if (plus === null || plus.getClientRects().length === 0) return void (left-- > 0 && requestAnimationFrame(press));
    // A list opens on the press, the drawer of a phone on the click.
    for (const type of ["pointerdown", "pointerup"]) plus.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" }));
    plus.click();
  };
  press();
}
