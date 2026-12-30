// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { plan, watchFields } from "../lines";

const LINE = 22;
const PADDING = 16;
const MAX = 200;
/** jsdom has no layout: a line of text is a paragraph, and an animation holds the height it was given. */
let held: number | null = null;
let animations: { target: Element; frames: Record<string, string[]>; cancel: () => void; onfinish: (() => void) | null }[] = [];
let reduced = false;
/** Tells the plugin that a size changed. */
let resized = () => {};
let boxTop = () => 0;
let stop = () => {};

function page(where: "chat" | "new thread") {
  document.body.innerHTML = `<div ${where === "chat" ? "data-scroll-footer" : ""}><form data-promptbox>
    <div data-promptbox-editor-scroll><div data-promptbox-editor-content><div class="ProseMirror" tabindex="0"><p>one</p></div></div></div>
  </form></div>`;
  return { box: document.querySelector("form")!, scroll: document.querySelector("[data-promptbox-editor-scroll]")!, text: document.querySelector<HTMLElement>(".ProseMirror")! };
}
const type = async (text: HTMLElement, lines: number) => {
  text.innerHTML = "<p>line</p>".repeat(lines);
  await Promise.resolve();
};

beforeEach(() => {
  [held, animations, reduced, boxTop] = [null, [], false, () => 0];
  vi.stubGlobal("ResizeObserver", class { constructor(call: () => void) { resized = call; } observe() {} disconnect() { resized = () => {}; } });
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  const text = () => document.querySelectorAll(".ProseMirror p").length * LINE;
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => text() + PADDING);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const height = this.matches(".ProseMirror") ? text() : (held ?? Math.min(MAX, text() + PADDING));
    return { height, top: this.matches("form") ? boxTop() : 0 } as DOMRect;
  });
  Element.prototype.animate = function (this: Element, frames: Record<string, string[]>) {
    if (frames.height) held = parseFloat(frames.height[0]!);
    const animation = { target: this, frames, onfinish: null, cancel: () => void (frames.height && (held = null)) };
    animations.push(animation);
    return animation as unknown as Animation;
  } as typeof Element.prototype.animate;
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("in a chat the text is held to the lower edge, in both directions", () => {
  expect(plan({ from: 38, to: 60, edgeMoves: 22, fits: true })).toEqual({ top: ["-22px", "0px"], motion: "clip" });
  expect(plan({ from: 60, to: 38, edgeMoves: -22, fits: true })).toEqual({ top: ["22px", "0px"], motion: "clip" });
});

test("a field that grows down shows the new line at once, unless the text is longer than the field", () => {
  expect(plan({ from: 38, to: 60, edgeMoves: 0, fits: true }).motion).toBe("spill");
  expect(plan({ from: 38, to: 200, edgeMoves: 0, fits: false }).motion).toBe("clip");
  expect(plan({ from: 60, to: 38, edgeMoves: 0, fits: true }).motion).toBe("clip");
});

test("a new line moves the height from the old one to the new one, and nothing stays after it", async () => {
  const { scroll, text } = page("chat");
  stop = watchFields();
  await type(text, 2);
  expect(animations.map(({ frames }) => frames)).toEqual([{ height: ["38px", "60px"] }, { top: ["-22px", "0px"] }]);
  expect(scroll.getAttribute("data-composer-lines")).toBe("clip");
  animations[0]!.onfinish!();
  expect(scroll.hasAttribute("data-composer-lines")).toBe(false);
  expect(held).toBeNull();
});

test("typing on the same line moves nothing", async () => {
  const { text } = page("chat");
  stop = watchFields();
  text.querySelector("p")!.firstChild!.nodeValue = "one two";
  await Promise.resolve();
  expect(animations).toEqual([]);
});

test("a line added halfway goes on from the height on screen", async () => {
  const { text } = page("chat");
  stop = watchFields();
  await type(text, 2);
  held = 50;
  await type(text, 3);
  expect(animations[2]!.frames).toEqual({ height: ["50px", "82px"] });
});

test("bb's one-line form, bb's own animation and reduced motion are left alone", async () => {
  const { box, text } = page("chat");
  stop = watchFields();
  box.setAttribute("data-promptbox-compact", "");
  await type(text, 2);
  box.removeAttribute("data-promptbox-compact");
  box.style.height = "90px";
  await type(text, 3);
  box.style.height = "";
  reduced = true;
  await type(text, 4);
  expect(animations).toEqual([]);
});

test("bb folds the composer halfway: the motion ends at once", async () => {
  const { box, scroll, text } = page("chat");
  stop = watchFields();
  await type(text, 2);
  box.setAttribute("data-promptbox-compact", "");
  await Promise.resolve();
  expect(scroll.hasAttribute("data-composer-lines")).toBe(false);
  expect(held).toBeNull();
});

test("a height changed by another width is where the next motion starts", async () => {
  const { text } = page("chat");
  stop = watchFields();
  // The same text on two lines, with no edit the plugin could see.
  const lines = vi.spyOn(document, "querySelectorAll").mockReturnValue({ length: 2 } as NodeListOf<Element>);
  resized();
  lines.mockRestore();
  await type(text, 3);
  expect(animations[0]!.frames).toEqual({ height: ["60px", "82px"] });
});

test("a field bb removed is let go", async () => {
  const { box, text } = page("chat");
  stop = watchFields();
  box.remove();
  resized();
  document.body.append(box);
  await type(text, 2);
  expect(animations).toEqual([]);
});

test("on the New thread screen of a phone the measured edge decides where the text is held", async () => {
  const { text } = page("new thread");
  // The box hangs from the lower end of the screen: the lower it is, the further down its top.
  boxTop = () => 800 - (held ?? document.querySelectorAll(".ProseMirror p").length * LINE + PADDING);
  stop = watchFields();
  await type(text, 2);
  expect(animations[1]!.frames).toEqual({ top: ["-22px", "0px"] });
});

test("a field that appears later is followed once it is touched, and not after the plugin stops", async () => {
  stop = watchFields();
  const { text } = page("new thread");
  text.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  await type(text, 2);
  expect(animations).toHaveLength(2);
  stop();
  await type(text, 3);
  expect(animations).toHaveLength(2);
});
