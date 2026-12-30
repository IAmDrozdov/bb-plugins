// @vitest-environment jsdom
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

let app: Awaited<ReturnType<typeof loadPluginApp>>;
beforeAll(async () => {
  app = await loadPluginApp(() => import("../app"));
});
// jsdom has no top layer, and gives no focus to what it thinks is hidden.
Object.assign(HTMLElement.prototype, {
  showPopover(this: HTMLElement) {
    this.removeAttribute("popover");
  },
  hidePopover(this: HTMLElement) {
    this.setAttribute("popover", "manual");
  },
});
beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = `<div data-thread-window></div><div data-app-composer-role="primary"><div data-follow-up-composer><form data-promptbox>
    <div class="ProseMirror" tabindex="0"></div><div data-promptbox-action-row><div data-promptbox-standard-actions></div></div></form></div></div>`;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const LIST = JSON.stringify([
  { provider: "codex", model: "gpt-9", level: "xhigh", name: "GPT-9" },
  { provider: "acp-demo", model: "demo-1", level: "high", name: "Demo" },
]);
const [GPT, DEMO] = ["codex/gpt-9/xhigh", "acp-demo/demo-1/high"] as const;
type Running = { id: string; threadId: string }[];

function open({ language = "en", reviewers = LIST, running = [] as Running, start = (ids: string[]): object => ({ running: ids.map((id, index) => ({ id, threadId: `thr_r${index + 1}` })), failed: [] }), statuses = {} as Record<string, string> } = {}) {
  const asked: string[][] = [];
  const slot = renderSlot(app.threadHeaderRows.find(({ id }) => id === "ai")!, { threadId: "thr_1", projectId: "proj_1", environment: null }, {
    settings: { oneLine: true, reviewers, language },
    context: { threadId: "thr_1", projectId: "proj_1" },
    composer: { selection: { providerId: "claude-code", model: "opus", reasoningLevel: "low", permissionMode: "auto" } },
    threads: Object.fromEntries(Object.entries({ thr_r1: "active", thr_r2: "active", ...statuses }).map(([id, status]) => [id, { status: "ready", thread: { id, status } }])) as never,
    sdk: { threads: { experimental_headState: async () => ({ contextWindowUsage: null, activePromptMode: null }) as never } },
    rpc: {
      running: () => ({ running }),
      start: ({ reviewers: ids }: { reviewers: string[] }) => {
        asked.push(ids);
        return start(ids);
      },
    } as never,
  });
  fireEvent.click(document.querySelector(".composer-ai button")!);
  return { asked, slot };
}
const panel = () => document.querySelector<HTMLElement>(".composer-ai-panel")!;
const list = () => panel().querySelector<HTMLButtonElement>(".composer-ai-models")!;
const isOpen = () => list().getAttribute("aria-expanded") === "true";
const switches = () => [...panel().querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')];
const on = () => switches().map((one) => one.getAttribute("aria-checked") === "true");
const go = () => panel().querySelector<HTMLButtonElement>(".composer-ai-go")!;
const links = () => [...panel().querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];

test("without reviewers the panel has no such group, a mistake in the setting is said", () => {
  open({ reviewers: "" });
  expect(panel().textContent).not.toContain("Review");
  cleanup();
  open({ reviewers: "[{}]" });
  expect(panel().textContent).toContain("the field “provider” is missing");
});

test("the list says who is chosen", async () => {
  open();
  expect(list().textContent).toBe("2 models");
  fireEvent.click(switches()[0]!);
  expect(list().textContent).toBe("Demo");
  fireEvent.click(switches()[1]!);
  expect(list().textContent).toBe("Choose");
  fireEvent.click(switches()[1]!);
  fireEvent.click(go());
  await waitFor(() => expect(list().textContent).toBe("Running: 1"));
  fireEvent.click(switches()[0]!);
  expect(list().textContent).toBe("Running: 1 · 1 more");
  expect(list().title).toBe("Demo · High · running\nGPT-9 · Extra High");
});

test("the panel in Russian", () => {
  open({ language: "ru" });
  expect(list().textContent).toBe("2 модели");
  expect(go().textContent).toBe("Запустить");
  expect(panel().getAttribute("aria-label")).toBe("Модель, доступ и ревью");
});

test("a choice made before the plugin was renamed still counts, a new one goes first", () => {
  localStorage.setItem("composer-lines:reviewers-off", JSON.stringify([GPT]));
  open();
  expect(on()).toEqual([false, true]);
  fireEvent.click(switches()[0]!);
  cleanup();
  open();
  expect(on()).toEqual([true, true]);
});

test("the list closes on a press outside and on Escape, the panel under it stays open", () => {
  open();
  const bb = vi.fn();
  document.addEventListener("keydown", bb);
  fireEvent.click(list());
  fireEvent.pointerDown(switches()[0]!);
  expect(isOpen()).toBe(true);
  fireEvent.pointerDown(document.body);
  expect(isOpen()).toBe(false);
  fireEvent.click(list());
  fireEvent.keyDown(list(), { key: "Escape" });
  expect(isOpen()).toBe(false);
  expect(document.activeElement).toBe(list());
  expect(panel().inert).toBeFalsy();
  expect(bb).not.toHaveBeenCalled();
  document.removeEventListener("keydown", bb);
});

test("the arrows walk the list opened with the keyboard, and it closes with the panel", () => {
  open();
  fireEvent.click(list(), { detail: 0 });
  expect(document.activeElement).toBe(switches()[0]);
  for (const [key, index] of [["ArrowDown", 1], ["ArrowDown", 0], ["ArrowUp", 1], ["Home", 0], ["End", 1]] as const) {
    fireEvent.keyDown(document.activeElement!, { key });
    expect(document.activeElement).toBe(switches()[index]);
  }
  fireEvent.click(document.querySelector(".composer-ai button")!);
  expect(isOpen()).toBe(false);
});

test("Tab goes on from the button of the list, and closes it", () => {
  open();
  fireEvent.click(list(), { detail: 0 });
  fireEvent.keyDown(document.activeElement!, { key: "Tab" });
  expect(document.activeElement).toBe(list());
  expect(isOpen()).toBe(false);
});

test("the focus stays on a line that becomes a link", async () => {
  open();
  fireEvent.click(list(), { detail: 0 });
  fireEvent.click(go());
  await waitFor(() => expect(links()).toHaveLength(2));
  expect(document.activeElement).toBe(links()[0]);
});

test("the choice counts for the start, and it stays", async () => {
  const { asked } = open();
  expect(on()).toEqual([true, true]);
  expect(panel().textContent).toContain("GPT-9 Extra High");
  fireEvent.click(switches()[0]!);
  expect(on()).toEqual([false, true]);
  fireEvent.click(switches()[1]!);
  expect(go().disabled).toBe(true);
  fireEvent.click(switches()[1]!);
  fireEvent.click(go());
  await waitFor(() => expect(links()).toHaveLength(1));
  expect(asked).toEqual([[DEMO]]);
  cleanup();
  open();
  expect(on()).toEqual([false, true]);
});

test("a running review has a link to its thread in place of the check mark, and is not started again", async () => {
  const { asked, slot } = open({ running: [{ id: GPT, threadId: "thr_r1" }] });
  await waitFor(() => expect(links()).toHaveLength(1));
  expect(switches()).toHaveLength(1);
  fireEvent.click(links()[0]!);
  expect(slot.inspection.navigateCalls).toMatchObject([{ method: "toThread", threadId: "thr_r1" }]);
  fireEvent.click(go());
  await waitFor(() => expect(asked).toEqual([[DEMO]]));
});

test("a second click while the reviews start does nothing", async () => {
  let done = (_: object) => {};
  const { asked } = open({ start: () => new Promise<object>((resolve) => (done = resolve)) });
  fireEvent.click(go());
  expect(go().disabled).toBe(true);
  fireEvent.click(go());
  await waitFor(() => expect(asked).toHaveLength(1));
  done({ running: [], failed: [] });
  await waitFor(() => expect(go().disabled).toBe(false));
});

test("the check mark comes back when the review has stopped", async () => {
  open({ running: [{ id: GPT, threadId: "thr_r1" }, { id: DEMO, threadId: "thr_r2" }], statuses: { thr_r1: "idle" } });
  await waitFor(() => expect(links()).toHaveLength(1));
  expect(switches()).toHaveLength(1);
});

test("a review that did not start is said by name", async () => {
  const said = vi.spyOn(toast, "error");
  open({ start: () => ({ running: [], failed: [{ id: GPT, message: "signed out" }] }) });
  fireEvent.click(go());
  await waitFor(() => expect(said).toHaveBeenCalledWith(expect.stringMatching(/^GPT-9: .*signed out$/)));
  expect(go().disabled).toBe(false);
});
