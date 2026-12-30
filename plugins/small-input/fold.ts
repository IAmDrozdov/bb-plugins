// The message field of a chat is folded to one line until the user is in it. bb has that form and a button for it; this
// presses the button when bb says that the user has left the field, and when a chat opens.

/** bb's own markup, all of it here. */
const FIELD = "[data-follow-up-composer]";
/** Not the editor of a message that is sent or waits in the queue: the user has just asked to change it. */
const BOX = `${FIELD} [data-promptbox]:not([data-inline-message-editor-frame] *)`;
const FOLD_BUTTON = '[data-promptbox-standard-actions] > button[aria-label="Collapse prompt box"]';
const TEXT = ".ProseMirror";
/** A chat with its field, and the part of it that holds the field and the cards over it. */
const CHAT = "[data-page-scroll-viewport]";
const FOOTER = "[data-scroll-footer]";
/** bb's one-line form. */
const FOLDED = "data-promptbox-compact";
/** The user is out of the field and of the menus it opened. bb itself folds only a narrow chat by it. */
const LEFT = "data-promptbox-collapsed";
const RECORDING = "data-promptbox-voice-active";

/** The click that takes the user out ends before the page moves under it. A framed page reports no presses, so this is time. */
const CLICK_MS = 250;
/** bb puts the caret into the field of a chat it opens. For this long that is bb, not the user. */
const OPENING_MS = 1500;

/** bb's one-line form with its borders, and less than two lines of text. */
const FOLDED_PX = 52;
const TWO_LINES_PX = 36;
/** In the one-line composer (one-line.ts) one line of text has nothing to give: folding it would only take its `+` away. */
function isLow(box: Element): boolean {
  // bb moves the height through this style: on the way up from the fold the box is low for a moment.
  if ((box as HTMLElement).style.height !== "") return false;
  const height = (element: Element | null) => (element instanceof HTMLElement ? element.offsetHeight : 0);
  // The text too: a field that grows for a second line is still low in its first frames.
  return height(box) > 0 && height(box) <= FOLDED_PX && height(box.querySelector(TEXT)) < TWO_LINES_PX;
}

export function canFold(box: Element): boolean {
  return box.isConnected && !box.hasAttribute(FOLDED) && !box.hasAttribute(RECORDING) && !isLow(box);
}

/** The field with the caret when the user presses in the chat beside it. An empty place there does not take the caret away. */
export function fieldBeside(pressed: EventTarget | null): Element | null {
  const box = document.activeElement?.closest(BOX) ?? null;
  if (box === null || !(pressed instanceof Element) || pressed.closest(`${FOOTER}, ${FIELD}`) !== null) return null;
  return pressed.closest(CHAT)?.contains(box) ? box : null;
}

const NOT_EDITING = ["Shift", "Alt", "Meta", "Control", "CapsLock", "Fn", "Escape", "Tab", "Dead", "Process"];
/** A key that does something to the text. A paste and a composed letter come as events of their own. */
export function isEditing({ key, metaKey, ctrlKey }: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey">): boolean {
  return !metaKey && !ctrlKey && !NOT_EDITING.includes(key);
}

/** bb's button clears the selection of the whole page: a text marked in the chat, the caret of another field. */
function keepSelection(run: () => void): void {
  const field = document.activeElement;
  const input = field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement ? field : null;
  const { selectionStart: start = null, selectionEnd: end = null, selectionDirection } = input ?? {};
  const selection = getSelection();
  const { anchorNode, anchorOffset = 0, focusNode, focusOffset = 0 } = selection ?? {};
  run();
  // Null in a field without a caret, such as a checkbox.
  if (input && start !== null) input.setSelectionRange(start, end, selectionDirection ?? undefined);
  else if (anchorNode?.isConnected && focusNode?.isConnected && !takesFocus(anchorNode)) selection?.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
}

/** A caret put into an editor moves the focus there. It can stay behind in the field when the user presses a button. */
function takesFocus(node: Node): boolean {
  const editor = (node instanceof Element ? node : node.parentElement)?.closest("[contenteditable=true]") ?? null;
  return editor !== null && editor !== document.activeElement;
}

/** Folds the field of every chat, now and later. The result stops it and leaves the fields as they are. */
export function foldFields(): () => void {
  const born = new WeakMap<Element, number>();
  const waiting = new Map<Element, ReturnType<typeof setTimeout>>();
  let lastAct = 0;
  let pressed = false;
  let quiet = false;
  let away: Element | null = null;

  /** A field with the caret keeps it: a chat opens ready for typing and dictation. */
  const fold = (box: Element) => {
    const button = box.querySelector<HTMLElement>(FOLD_BUTTON);
    if (button === null) return;
    const text = box.querySelector<HTMLElement>(TEXT);
    const hasCaret = text !== null && document.activeElement === text;
    keepSelection(() => {
      button.click();
      if (!hasCaret) return;
      quiet = true;
      text.focus({ preventScroll: true });
      quiet = false;
    });
  };
  const holdsFolded = (text: Element | null) => text !== null && document.activeElement === text && text.closest(BOX)?.hasAttribute(FOLDED) === true;
  // bb unfolds a field when it gets the focus. The browser sends that again when the user comes back from another app.
  const onFocus = (event: Event) => {
    const isReturn = away !== null && away === event.target && holdsFolded(away);
    if (quiet || isReturn) event.stopImmediatePropagation();
  };
  const unfold = (target: EventTarget | null) => {
    const text = target instanceof Element ? target.closest(TEXT) : null;
    if (!holdsFolded(text)) return;
    away = null;
    text!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  };

  const isOpening = (box: Element) => {
    const since = born.get(box) ?? 0;
    return since > lastAct && performance.now() - since < OPENING_MS;
  };
  const foldLater = (box: Element, isOut: () => boolean) => {
    clearTimeout(waiting.get(box));
    waiting.set(
      box,
      setTimeout(() => {
        if (pressed) return foldLater(box, isOut);
        waiting.delete(box);
        if (canFold(box) && isOut()) fold(box);
      }, CLICK_MS),
    );
  };
  const hasLeft = (box: Element) => box.hasAttribute(LEFT);
  const states = new MutationObserver((changes) => {
    for (const box of new Set(changes.map(({ target }) => target as Element))) {
      if (!canFold(box)) continue;
      if (isOpening(box)) fold(box);
      else if (hasLeft(box)) foldLater(box, () => hasLeft(box));
    }
  });
  // bb's own dictation and other plugins write into the field without any event. A draft is put in while the chat opens.
  const texts = new MutationObserver((changes) => {
    const changed = new Set(changes.map(({ target }) => (target instanceof Element ? target : target.parentElement)?.closest(BOX) ?? null));
    for (const one of changed) if (one !== null && isOpening(one) && canFold(one)) fold(one);
    const text = document.activeElement;
    const box = text?.closest(BOX) ?? null;
    if (box === null || !holdsFolded(text) || isOpening(box)) return;
    if (changes.some(({ target }) => text!.contains(target))) unfold(text);
  });
  const meet = (box: Element) => {
    if (born.has(box)) return;
    born.set(box, performance.now());
    states.observe(box, { attributes: true, attributeFilter: [FOLDED, LEFT, RECORDING] });
    texts.observe(box, { childList: true, characterData: true, subtree: true });
    if (canFold(box)) fold(box);
  };
  // Runs before the page is painted, so a chat opens with its field folded. Looks only into what was added.
  const arrivals = new MutationObserver((changes) => {
    for (const { addedNodes } of changes) {
      for (const node of addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(BOX)) meet(node);
        else if (node.firstElementChild) for (const box of node.querySelectorAll(BOX)) meet(box);
      }
    }
  });

  const onPress = (event: Event) => {
    const at = (lastAct = performance.now());
    pressed = true;
    const beside = fieldBeside(event.target);
    // Unless the user has typed since.
    if (beside !== null) foldLater(beside, () => lastAct === at);
    // After the browser has put the caret where the press was: the field grows under the mouse.
    setTimeout(unfold, 0, event.target);
  };
  const onRelease = () => {
    pressed = false;
  };
  const onKey = (event: KeyboardEvent) => {
    lastAct = performance.now();
    if (isEditing(event) && !event.isComposing) unfold(event.target);
  };
  const onText = (event: Event) => {
    lastAct = performance.now();
    if (!(event as InputEvent).isComposing) unfold(event.target);
  };
  const onAway = (event: Event) => {
    if (event.target === event.currentTarget) away = document.activeElement;
  };
  const onBack = (event: Event) => {
    if (event.target === event.currentTarget) setTimeout(() => (away = null));
  };

  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  window.addEventListener("focusin", onFocus, options);
  window.addEventListener("pointerdown", onPress, options);
  for (const end of ["pointerup", "pointercancel", "dragend"]) window.addEventListener(end, onRelease, options);
  window.addEventListener("keydown", onKey, options);
  window.addEventListener("blur", onAway, options);
  window.addEventListener("focus", onBack, options);
  // Text that comes without a key: a dictation app, a paste, a drop, a letter composed of several keys.
  for (const kind of ["input", "paste", "drop", "compositionend"]) window.addEventListener(kind, onText, options);
  for (const box of document.querySelectorAll(BOX)) meet(box);
  arrivals.observe(document.body, { childList: true, subtree: true });
  return () => {
    listeners.abort();
    arrivals.disconnect();
    states.disconnect();
    texts.disconnect();
    for (const timer of waiting.values()) clearTimeout(timer);
  };
}
