// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { canFold, fieldBeside, foldFields, isEditing } from "../fold";

let stop = () => {};
let focusSeen = 0;

/** A copy of bb's markup and of what bb does with it: the button folds, blurs and clears the selection; the focus unfolds. */
function chat(id: string) {
  const part = document.createElement("section");
  part.innerHTML = `<div data-page-scroll-viewport><p>talk ${id}</p><button class="row">Ran a command</button>
    <div data-scroll-footer><button class="card">Changes</button><div data-follow-up-composer><form data-promptbox>
      <div class="ProseMirror" contenteditable="true" tabindex="0"><p>draft</p></div>
      <div data-promptbox-standard-actions><button type="button" aria-label="Collapse prompt box"></button></div>
    </form></div></div></div>`;
  const box = part.querySelector("form")!;
  const text = part.querySelector<HTMLElement>(".ProseMirror")!;
  const button = part.querySelector<HTMLElement>("[aria-label]")!;
  button.addEventListener("click", () => {
    text.blur();
    getSelection()!.removeAllRanges();
    box.setAttribute("data-promptbox-compact", "");
    box.setAttribute("data-promptbox-collapsed", "");
  });
  return { part, box, text, row: part.querySelector<HTMLElement>(".row")!, card: part.querySelector<HTMLElement>(".card")!, talk: part.querySelector("p")! };
}
const bbHearsFocus = (event: Event) => {
  const box = (event.target as Element).closest("[data-promptbox]");
  if (box === null) return;
  focusSeen++;
  box.removeAttribute("data-promptbox-compact");
  box.removeAttribute("data-promptbox-collapsed");
};
const isFolded = (box: Element) => box.hasAttribute("data-promptbox-compact");
const settle = () => vi.advanceTimersByTimeAsync(0);
/** The user goes to another element. bb marks the field a frame later. */
const leaveFor = async (box: Element, to: HTMLElement | null) => {
  to?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  if (to) to.focus();
  else (document.activeElement as HTMLElement).blur();
  box.setAttribute("data-promptbox-collapsed", "");
  await settle();
};
const release = () => window.dispatchEvent(new Event("pointerup"));
const open = async (one: ReturnType<typeof chat>) => {
  document.body.append(one.part);
  await settle();
  one.text.focus();
  await settle();
};
const key = (text: HTMLElement, name: string, more = {}) => text.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, ...more }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.advanceTimersByTime(10_000);
  focusSeen = 0;
  document.body.innerHTML = "";
  document.addEventListener("focusin", bbHearsFocus);
  stop = foldFields();
});
afterEach(() => {
  stop();
  document.removeEventListener("focusin", bbHearsFocus);
  vi.useRealTimers();
});

test("a chat opens folded, with the caret in the field", async () => {
  const one = chat("a");
  await open(one);
  expect(isFolded(one.box)).toBe(true);
  expect(document.activeElement).toBe(one.text);
  expect(focusSeen).toBe(1);
});

test("a chat that was open before the plugin folds too", async () => {
  stop();
  const one = chat("a");
  await open(one);
  expect(isFolded(one.box)).toBe(false);
  stop = foldFields();
  expect([isFolded(one.box), document.activeElement === one.text]).toEqual([true, true]);
});

test("the first key, a paste and dictated text open the field", async () => {
  for (const act of [(text: HTMLElement) => key(text, "a"), (text: HTMLElement) => text.dispatchEvent(new Event("paste", { bubbles: true })), (text: HTMLElement) => text.dispatchEvent(new Event("input", { bubbles: true }))]) {
    const one = chat("a");
    document.body.innerHTML = "";
    await open(one);
    await vi.advanceTimersByTimeAsync(10);
    act(one.text);
    await settle();
    expect(isFolded(one.box)).toBe(false);
  }
});

test("a press on the folded field that has the caret opens it", async () => {
  const one = chat("a");
  await open(one);
  await vi.advanceTimersByTimeAsync(10);
  one.text.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(1);
  expect(isFolded(one.box)).toBe(false);
});

test("Shift, Escape, Tab and shortcuts are not editing", () => {
  for (const name of ["Shift", "Escape", "Tab", "Meta", "Dead"]) expect(isEditing({ key: name, metaKey: false, ctrlKey: false })).toBe(false);
  expect(isEditing({ key: "k", metaKey: true, ctrlKey: false })).toBe(false);
  for (const name of ["я", " ", "ArrowUp", "Backspace"]) expect(isEditing({ key: name, metaKey: false, ctrlKey: false })).toBe(true);
});

/** A chat whose field the user is typing in. */
async function typing() {
  const one = chat("a");
  await open(one);
  await vi.advanceTimersByTimeAsync(2000);
  key(one.text, "a");
  await settle();
  return one;
}

test("the field folds after the user leaves it, when the click is over", async () => {
  const one = await typing();
  await leaveFor(one.box, one.row);
  await vi.advanceTimersByTimeAsync(600);
  expect(isFolded(one.box)).toBe(false);
  release();
  await vi.advanceTimersByTimeAsync(260);
  expect(isFolded(one.box)).toBe(true);
});

test("a caret left behind in the field does not bring the focus back", async () => {
  const one = await typing();
  const restore = vi.spyOn(Selection.prototype, "setBaseAndExtent");
  await leaveFor(one.box, one.row);
  getSelection()!.collapse(one.text.firstChild!.firstChild, 2);
  release();
  await vi.advanceTimersByTimeAsync(260);
  expect(restore).not.toHaveBeenCalled();
  restore.mockRestore();
  expect(isFolded(one.box)).toBe(true);
});

test("text marked in the chat and the caret of another input stay", async () => {
  const one = await typing();
  await leaveFor(one.box, null);
  getSelection()!.setBaseAndExtent(one.talk.firstChild!, 1, one.talk.firstChild!, 4);
  await vi.advanceTimersByTimeAsync(260);
  expect(isFolded(one.box)).toBe(true);
  expect(getSelection()!.toString()).toBe("alk");

  const two = await typing();
  const search = Object.assign(document.createElement("input"), { value: "search" });
  document.body.append(search);
  await leaveFor(two.box, search);
  release();
  search.setSelectionRange(2, 4);
  await vi.advanceTimersByTimeAsync(260);
  expect([isFolded(two.box), search.selectionStart, search.selectionEnd]).toEqual([true, 2, 4]);
});

test("back in the field within the wait: it stays open", async () => {
  const one = await typing();
  await leaveFor(one.box, null);
  await vi.advanceTimersByTimeAsync(100);
  one.text.focus();
  await vi.advanceTimersByTimeAsync(600);
  expect(isFolded(one.box)).toBe(false);
});

test("a recording keeps the field open, and it folds when that ends", async () => {
  const one = await typing();
  one.box.setAttribute("data-promptbox-voice-active", "");
  await leaveFor(one.box, null);
  await vi.advanceTimersByTimeAsync(600);
  expect(isFolded(one.box)).toBe(false);
  one.box.removeAttribute("data-promptbox-voice-active");
  await vi.advanceTimersByTimeAsync(260);
  expect(isFolded(one.box)).toBe(true);
});

test("a press in the chat that leaves the caret folds the field, unless the user types on", async () => {
  const one = await typing();
  one.talk.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  release();
  await vi.advanceTimersByTimeAsync(260);
  expect([isFolded(one.box), document.activeElement === one.text]).toEqual([true, true]);

  key(one.text, "b");
  await settle();
  one.talk.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  release();
  await vi.advanceTimersByTimeAsync(100);
  key(one.text, "c");
  await vi.advanceTimersByTimeAsync(600);
  expect(isFolded(one.box)).toBe(false);
});

test("text that bb or a plugin writes opens the field, a draft that comes with the chat does not", async () => {
  const one = chat("a");
  await open(one);
  one.text.innerHTML = "<p>the saved draft</p>";
  await settle();
  expect(isFolded(one.box)).toBe(true);
  await vi.advanceTimersByTimeAsync(2000);
  one.box.querySelector("[data-promptbox-standard-actions]")!.append(document.createElement("i"));
  await settle();
  expect(isFolded(one.box)).toBe(true);
  one.text.firstChild!.firstChild!.nodeValue = "dictated";
  await settle();
  expect(isFolded(one.box)).toBe(false);
});

test("back from another app a folded field stays folded, and later focus opens it", async () => {
  const one = chat("a");
  await open(one);
  await vi.advanceTimersByTimeAsync(2000);
  window.dispatchEvent(new Event("blur"));
  window.dispatchEvent(new Event("focus"));
  one.text.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(10);
  expect(isFolded(one.box)).toBe(true);
  one.text.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  expect(isFolded(one.box)).toBe(false);
});

test("a letter composed of several keys opens the field when it is ready", async () => {
  const one = chat("a");
  await open(one);
  await vi.advanceTimersByTimeAsync(10);
  key(one.text, "Dead");
  one.text.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
  await settle();
  expect(isFolded(one.box)).toBe(true);
  one.text.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  await settle();
  expect(isFolded(one.box)).toBe(false);
});

test("the editor of a sent or queued message is left alone", async () => {
  const one = chat("a");
  const frame = document.createElement("div");
  frame.setAttribute("data-inline-message-editor-frame", "");
  frame.append(one.part);
  document.body.append(frame);
  one.text.focus();
  await vi.advanceTimersByTimeAsync(2000);
  expect([isFolded(one.box), fieldBeside(one.talk)]).toEqual([false, null]);
});

test("a press on a card over the field or in another chat is not a press beside it", async () => {
  const one = await typing();
  const two = chat("b");
  expect(fieldBeside(one.talk)).toBe(one.box);
  expect([one.card, one.text, two.talk, document.body].map(fieldBeside)).toEqual([null, null, null, null]);
});

test("without bb's button nothing happens, and after the stop nothing folds", async () => {
  const one = chat("a");
  one.part.querySelector("[aria-label]")!.remove();
  await open(one);
  expect(isFolded(one.box)).toBe(false);

  const two = await typing();
  await leaveFor(two.box, null);
  stop();
  await vi.advanceTimersByTimeAsync(600);
  expect([isFolded(two.box), canFold(two.box)]).toEqual([false, true]);
});

test("a field of one line stays as it is, a taller one folds", async () => {
  const one = chat("a");
  const size = (box: number, text: number) => {
    Object.defineProperty(one.box, "offsetHeight", { value: box, configurable: true });
    Object.defineProperty(one.text, "offsetHeight", { value: text, configurable: true });
  };
  size(50, 22);
  await open(one);
  expect(isFolded(one.box)).toBe(false);
  // The draft comes a moment after the chat; the box still grows.
  size(50, 44);
  one.text.innerHTML = "<p>one</p><p>two</p>";
  await settle();
  expect(isFolded(one.box)).toBe(true);
  one.box.removeAttribute("data-promptbox-compact");
  size(114, 22);
  expect(canFold(one.box)).toBe(true);
  // bb still moves the box up from the fold.
  size(50, 22);
  expect(canFold(one.box)).toBe(false);
  one.box.style.height = "50px";
  expect(canFold(one.box)).toBe(true);
});
