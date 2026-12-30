// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { HIDE_CARD_CSS, LINK_ATTR, linkOf, linkTaskNames, paneOf, touchesCard, unlinkAll, type LinkTarget } from "../strip-links";

/** Two panes as bb 0.52 draws them: header rows beside the thread window, the background card above the composer. */
function panes() {
  document.body.innerHTML = `
    <div id="left">
      <div data-thread-header-rows=""><span id="marker-left" hidden></span></div>
      <div data-thread-window="">
        <section aria-label="Background commands">
          <div aria-label="Background command: Счётчик">
            <span>Running background command:</span>
            <span class="min-w-0 truncate" title="Счётчик">Счётчик</span>
            <button aria-label="Stop background command: Счётчик">Stop</button>
          </div>
        </section>
      </div>
    </div>
    <div id="right">
      <div data-thread-header-rows=""><span id="marker-right" hidden></span></div>
      <div data-thread-window="">
        <section aria-label="Background activity">
          <button aria-expanded="true"><span>Running 3 background activities</span><span title="Build">Build</span></button>
          <section role="region">
            <div><span title="Build">Build</span></div>
            <div><span title="Build">Build</span></div>
            <div><span title="Review the diff">Review the diff</span><span title="Model: haiku">haiku</span></div>
          </section>
        </section>
      </div>
    </div>`;
}

const task = (itemId: string, description: string, startedAt: number | null): LinkTarget => ({ itemId, description, startedAt });

describe("links in the card above the composer", () => {
  beforeEach(panes);

  it("finds each pane from its own header row, not a neighbour's", () => {
    expect(paneOf(document.getElementById("marker-left")!)?.id).toBe("left");
    expect(paneOf(document.getElementById("marker-right")!)?.id).toBe("right");
  });

  it("links a task's name, and only in its own pane", () => {
    const left = document.getElementById("left")!;
    expect(linkTaskNames(left, [task("c1", "Счётчик", 1)])).toBe(1);
    const name = left.querySelector<HTMLElement>('[title="Счётчик"]')!;
    expect(name.getAttribute(LINK_ATTR)).toBe("c1");
    expect(name.getAttribute("role")).toBe("link");
    expect(name.tabIndex).toBe(0);
    expect(document.getElementById("right")!.querySelector(`[${LINK_ATTR}]`)).toBeNull();
    expect(linkOf(left, name.firstChild)).toBe(name);
    expect(linkOf(left, left.querySelector("button"))).toBeNull();
  });

  it("gives same-named tasks to rows newest first, skips bb's toggle and the model label", () => {
    const right = document.getElementById("right")!;
    const linked = linkTaskNames(right, [task("old", "Build", 1), task("agent", "Review the diff", 2), task("new", "Build", 3)]);
    expect(linked).toBe(3);
    const ids = Array.from(right.querySelectorAll(`[${LINK_ATTR}]`)).map((element) => element.getAttribute(LINK_ATTR));
    expect(ids).toEqual(["new", "old", "agent"]);
    expect(right.querySelector("button [title]")!.hasAttribute(LINK_ATTR)).toBe(false);
    expect(right.querySelector('[title="Model: haiku"]')!.hasAttribute(LINK_ATTR)).toBe(false);
  });

  it("drops a link whose task ended and removes every mark on cleanup", () => {
    const right = document.getElementById("right")!;
    linkTaskNames(right, [task("old", "Build", 1), task("new", "Build", 3)]);
    linkTaskNames(right, [task("new", "Build", 3)]);
    expect(Array.from(right.querySelectorAll(`[${LINK_ATTR}]`)).map((element) => element.getAttribute(LINK_ATTR))).toEqual(["new"]);
    unlinkAll(right);
    const name = right.querySelector<HTMLElement>('section[role="region"] [title="Build"]')!;
    expect(name.hasAttribute(LINK_ATTR) || name.hasAttribute("role") || name.hasAttribute("tabindex")).toBe(false);
  });

  it("reacts to changes in or around the card, not to the rest of the pane", async () => {
    const left = document.getElementById("left")!;
    const seen: boolean[] = [];
    const observer = new MutationObserver((records) => seen.push(records.some(touchesCard)));
    observer.observe(left, { childList: true, subtree: true });
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    left.querySelector("[data-thread-window]")!.prepend(document.createElement("p"));
    await flush();
    left.querySelector('section[aria-label="Background commands"] div')!.append(document.createElement("span"));
    await flush();
    const wrapper = document.createElement("div");
    wrapper.innerHTML = '<section aria-label="Background agents"></section>';
    left.querySelector("[data-thread-window]")!.append(wrapper);
    await flush();
    observer.disconnect();
    expect(seen).toEqual([false, true, true]);
  });
});

describe("the hidden card", () => {
  const shown = (label: string) => {
    document.body.innerHTML = `<style>${HIDE_CARD_CSS}</style><div data-promptbox-shell=""><section aria-label="${label}"></section></div>`;
    return getComputedStyle(document.querySelector("section")!).display !== "none";
  };

  it("goes when the sidebar has rows for its tasks", () => {
    expect(["Background commands", "Background agents", "Background activity"].filter(shown)).toEqual([]);
  });

  it("stays for scripts, and so do bb's other cards", () => {
    const others = ["Background scripts", "Thread context before sending", "Thread history"];
    expect(others.filter(shown)).toEqual(others);
  });
});
