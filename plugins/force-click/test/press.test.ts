// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchPresses } from "../press";

// A copy of the parts of bb's row that the plugin relies on.
const ROW = (id: string) => `<div data-sidebar-rename-row=""><span><a href="/threads/${id}" data-sidebar-thread-id="${id}"></a><span class="bb-thread-title">${id}</span></span>
  <button data-thread-actions-trigger=""><svg></svg></button></div>`;

let under: Element | null;
let watch: ReturnType<typeof watchPresses>;
const menus = vi.fn();
const opened = vi.fn();
const link = (id: string) => document.querySelector(`[data-sidebar-thread-id="${id}"]`)!;

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = `<main><div data-sidebar-rename-row=""><span id="section">acme</span>${ROW("thr_1")}${ROW("thr_2")}</div><p id="chat">text</p></main>`;
  document.elementFromPoint = () => under;
  const list = document.querySelector("main")!;
  list.addEventListener("contextmenu", (event) => menus((event.target as Element).closest("a")?.dataset.sidebarThreadId, event.clientX, event.clientY));
  list.addEventListener("click", (event) => (event.preventDefault(), opened()));
  watch = watchPresses();
});
afterEach(() => {
  watch.stop();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function fire(type: string, target: Element, over: PointerEventInit = {}) {
  const init = { bubbles: true, cancelable: true, button: 0, clientX: 40, clientY: 90, pointerId: 1, pointerType: "mouse", ...over };
  target.dispatchEvent(type.startsWith("pointer") ? new PointerEvent(type, init) : new MouseEvent(type, init));
}
function down(target: Element, over?: PointerEventInit) {
  under = target;
  fire("pointerdown", target, over);
}
function up(target: Element) {
  for (const type of ["pointerup", "mouseup", "click"]) fire(type, target);
}

describe("a harder press", () => {
  it("opens the menu of the row under the mouse, and its release does not open the thread", () => {
    down(link("thr_2"));
    watch.force();
    expect(menus.mock.calls).toEqual([["thr_2", 40, 90]]);
    up(link("thr_2"));
    expect(opened).not.toHaveBeenCalled();
  });

  it("does not choose an item of the menu that came up under the mouse", () => {
    const chosen = vi.fn();
    const item = document.createElement("div");
    document.body.append(item);
    item.addEventListener("pointerup", chosen);
    down(link("thr_1"));
    watch.force();
    up(item);
    expect(chosen).not.toHaveBeenCalled();
  });

  it("ends both drags that bb prepares for the row, before the menu opens", () => {
    const order: string[] = [];
    const note = (event: Event) => void order.push(event.type);
    const types = ["pointercancel", "mouseup", "contextmenu"];
    for (const type of types) document.addEventListener(type, note);
    down(link("thr_1"));
    watch.force();
    for (const type of types) document.removeEventListener(type, note);
    expect(order).toEqual(types);
  });

  it("leaves the next click alone, also when the release brought none", () => {
    down(link("thr_1"));
    watch.force();
    fire("pointerup", document.body);
    vi.advanceTimersByTime(1);
    fire("click", link("thr_1"));
    expect(opened).toHaveBeenCalledOnce();
  });

  it("still counts right after a very quick press, not later", () => {
    down(link("thr_1"));
    up(link("thr_1"));
    vi.advanceTimersByTime(100);
    watch.force();
    expect(menus).toHaveBeenCalledOnce();
    down(link("thr_1"));
    up(link("thr_1"));
    vi.advanceTimersByTime(400);
    watch.force();
    expect(menus).toHaveBeenCalledOnce();
  });
});

describe("nothing happens", () => {
  it("without a press on a row", () => {
    watch.force();
    down(document.querySelector("#chat")!);
    watch.force();
    expect(menus).not.toHaveBeenCalled();
  });

  it.each([
    ["on a button of the row", () => down(document.querySelector("svg")!)],
    ["on the name of a section, which holds rows", () => down(document.querySelector("#section")!)],
    ["with a finger", () => down(link("thr_1"), { pointerType: "touch" })],
    ["with Control held", () => down(link("thr_1"), { ctrlKey: true })],
    ["after a drag began", () => (down(link("thr_1")), fire("pointermove", link("thr_1"), { clientX: 60 }))],
    ["when another row came under the mouse", () => (down(link("thr_1")), (under = link("thr_2")))],
    ["after bb took the press away", () => (down(link("thr_1")), fire("pointercancel", link("thr_1")))],
  ])("%s", (_, press) => {
    press();
    watch.force();
    expect(menus).not.toHaveBeenCalled();
  });

  it("to an ordinary click", () => {
    down(link("thr_1"));
    up(link("thr_1"));
    expect(opened).toHaveBeenCalledOnce();
    expect(menus).not.toHaveBeenCalled();
  });
});
