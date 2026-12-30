// @vitest-environment jsdom
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { usageOf } from "../ai-button";
import { readings } from "../limits";
import { composerPlaces, ONE_LINE } from "../one-line";

let app: Awaited<ReturnType<typeof loadPluginApp>>;
beforeAll(async () => {
  app = await loadPluginApp(() => import("../app"));
});

/** bb's chat, as far as the plugin reads it. */
const COMPOSER = `<div data-app-composer-role="primary"><div data-follow-up-composer><form data-promptbox><div class="ProseMirror" contenteditable="true" tabindex="0"></div>
  <div data-promptbox-action-row><div id="send" data-promptbox-standard-actions></div></div></form></div></div>`;
beforeEach(() => {
  document.body.innerHTML = `<div data-thread-window></div>${COMPOSER}`;
});
afterEach(() => {
  cleanup();
  readings.clear();
  document.documentElement.removeAttribute(ONE_LINE);
});

const picked = { providerId: "claude-code", model: "opus", reasoningLevel: "low", permissionMode: "accept-edits" } as const;
interface Given {
  threadId?: string;
  oneLine?: boolean;
  used?: number;
  permissionMode?: "accept-edits" | "full";
  plan?: boolean;
  limits?: Record<string, object>;
  usageLimits?: () => Promise<never>;
}
function open({ threadId = "thr_1", oneLine = true, used = 0, permissionMode = "accept-edits", plan = false, limits = {}, usageLimits = async () => limits as never }: Given = {}) {
  return renderSlot(app.threadHeaderRows.find(({ id }) => id === "ai")!, { threadId, projectId: "proj_1", environment: null }, {
    settings: { oneLine },
    context: { threadId, projectId: "proj_1" },
    composer: { selection: { ...picked, permissionMode } },
    sdk: { threads: { experimental_headState: async () => ({ contextWindowUsage: { usedTokens: used, modelContextWindow: 200_000, estimated: false }, activePromptMode: plan ? { mode: "plan", prompt: "", providerId: "claude-code" } : null }) as never }, system: { usageLimits } },
  });
}
const oneLine = () => document.documentElement.hasAttribute(ONE_LINE);
const button = () => document.querySelector<HTMLButtonElement>("[data-promptbox-action-row] .composer-ai button")!;
const panel = () => document.querySelector<HTMLElement>("[data-follow-up-composer] .composer-ai-panel")!;
const isOpen = () => !panel().inert && button().getAttribute("aria-expanded") === "true";
const model = () => panel().querySelector('[aria-label="Model"]') as HTMLInputElement;
const access = () => panel().querySelector('[aria-label="Permission mode"]') as HTMLSelectElement | null;
const text = () => document.querySelector<HTMLElement>(".ProseMirror")!;
const press = (target: Element) => fireEvent.pointerDown(target);

test("one button before bb's own opens the model and the access", () => {
  open();
  expect(button().parentElement!.nextElementSibling!.id).toBe("send");
  expect(isOpen()).toBe(false);
  fireEvent.click(button());
  expect(isOpen()).toBe(true);
  expect(model().value).toBe("opus");
  expect(access()).not.toBeNull();
  expect(oneLine()).toBe(true);
  fireEvent.click(button());
  expect(isOpen()).toBe(false);
});

test("a press outside closes the panel, a press inside does not", () => {
  open();
  fireEvent.click(button());
  press(model());
  expect(isOpen()).toBe(true);
  const left = vi.fn();
  document.querySelector("[data-follow-up-composer]")!.addEventListener("focusout", left);
  press(document.body);
  expect(isOpen()).toBe(false);
  expect(left).toHaveBeenCalledTimes(1);
});

test("opened with the keyboard, the panel takes the focus; with the mouse the caret stays", () => {
  open();
  text().focus();
  fireEvent.click(button(), { detail: 1 });
  expect(document.activeElement).toBe(text());
  fireEvent.click(button(), { detail: 1 });
  fireEvent.click(button(), { detail: 0 });
  expect(panel().contains(document.activeElement)).toBe(true);
});

test("Escape closes the panel, goes back to the text and does not reach bb", () => {
  const bb = vi.fn();
  document.addEventListener("keydown", bb);
  open();
  fireEvent.click(button());
  fireEvent.keyDown(text(), { key: "Escape" });
  expect(isOpen()).toBe(false);
  expect(document.activeElement).toBe(text());
  expect(bb).not.toHaveBeenCalled();
  fireEvent.keyDown(text(), { key: "Escape" });
  expect(bb).toHaveBeenCalledTimes(1);
  document.removeEventListener("keydown", bb);
});

test("the button gives the caret back when the focus is in the panel", () => {
  open();
  fireEvent.click(button(), { detail: 1 });
  panel().querySelector("button")!.focus();
  fireEvent.click(button(), { detail: 1 });
  expect(isOpen()).toBe(false);
  expect(document.activeElement).toBe(text());
});

test("the focus in another part of the page closes the panel", () => {
  const other = document.body.appendChild(document.createElement("button"));
  open();
  fireEvent.click(button());
  text().focus();
  expect(isOpen()).toBe(true);
  act(() => other.focus());
  expect(isOpen()).toBe(false);
});

test("Escape is not taken from a dialog or while bb hides the composer", () => {
  const dialog = document.body.appendChild(document.createElement("input"));
  const bb = vi.fn();
  document.addEventListener("keydown", bb);
  open();
  fireEvent.click(button());
  fireEvent.keyDown(dialog, { key: "Escape" });
  document.querySelector<HTMLElement>("[data-follow-up-composer]")!.hidden = true;
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(bb).toHaveBeenCalledTimes(2);
  document.removeEventListener("keydown", bb);
});

test("while a list is open over the panel, a press and Escape are for the list", () => {
  open();
  fireEvent.click(button());
  const list = panel().querySelector("button")!;
  list.setAttribute("aria-expanded", "true");
  press(document.body);
  fireEvent.keyDown(text(), { key: "Escape" });
  expect(isOpen()).toBe(true);
  list.setAttribute("aria-expanded", "false");
  press(document.body);
  expect(isOpen()).toBe(false);
});

test("without the setting nothing changes", () => {
  open({ oneLine: false });
  expect(document.querySelector(".composer-ai, .composer-ai-panel")).toBeNull();
  expect(oneLine()).toBe(false);
});

test("a value the picker reports by itself does not reach the chat, a picked one does", async () => {
  const { inspection } = open();
  const apply = [...document.querySelectorAll("button")].find((button) => button.textContent === "Apply execution selection")!;
  fireEvent.click(apply);
  expect(inspection.composer.selections).toEqual([]);
  fireEvent.pointerDown(apply);
  fireEvent.change(model(), { target: { value: "sonnet" } });
  fireEvent.click(apply);
  await waitFor(() => expect(inspection.composer.selections).toMatchObject([{ providerId: "claude-code", model: "sonnet" }]));
  expect(model().value).toBe("sonnet");
});

test("full access is marked", () => {
  open({ permissionMode: "full" });
  expect(access()!.closest(".composer-ai-picker")!.getAttribute("data-mode")).toBe("full");
});

test("a planning turn is not shown as full access, and its mode cannot be changed", async () => {
  open({ permissionMode: "full", plan: true });
  await waitFor(() => expect(access()).toBeNull());
  expect(panel().textContent).toContain("Plan");
});

test("without a composer the last values stay and cannot be changed", async () => {
  const chat = open();
  expect(model().closest("fieldset")!.disabled).toBe(false);
  await chat.behavior.setComposerScope({ kind: "thread", threadId: "thr_other", projectId: "proj_1", environmentId: null } as never);
  expect(model().value).toBe("opus");
  expect(model().closest("fieldset")!.disabled).toBe(true);
});

const RESET = "2099-01-05T00:00:00.000Z";
const claude = (usedPercent: number) => ({ "claude-code": { status: "ok", windows: [{ label: "Weekly limit", kind: "weekly", usedPercent, resetsAt: RESET }] } });
const ring = () => button().querySelector("[data-level]");
const meters = () => [...panel().querySelectorAll(".composer-ai-usage")].map((meter) => [meter.getAttribute("data-level"), meter.textContent]);

test("the ring is the limit of the plan, in a color once it is nearly full", async () => {
  for (const [used, level] of [[42, "low"], [80, "high"], [96, "full"]] as const) {
    open({ limits: claude(used) });
    expect(ring()).toBeNull();
    await waitFor(() => expect(ring()!.getAttribute("data-level")).toBe(level));
    expect(ring()!.getAttribute("stroke-dasharray")).toBe(`${used} 100`);
    expect(button().title).toContain(`Лимит: ${used} % · неделя`);
    expect(meters()[0]![1]).toContain(`${used} % · неделя, сброс`);
    cleanup();
    readings.clear();
  }
});

test("two chats of one provider share a reading", async () => {
  const usageLimits = vi.fn(async () => claude(42) as never);
  open({ usageLimits });
  open({ threadId: "thr_2", usageLimits });
  await waitFor(() => expect(document.querySelectorAll(".composer-ai [data-level]")).toHaveLength(2));
  expect(usageLimits).toHaveBeenCalledTimes(1);
});

test("the context is in the panel only", async () => {
  open({ used: 186_000 });
  await waitFor(() => expect(meters()).toEqual([["full", "93 % · 186k / 200k"]]));
  expect(ring()).toBeNull();
});

test("the account another plugin has chosen counts, not the one bb reads", async () => {
  open({ limits: claude(77) });
  const slot = document.querySelector("[data-composer-lines-slot]")!;
  const control = document.createElement("span");
  const say = (usedPercent: number) => control.setAttribute("data-composer-lines-limits", JSON.stringify([{ label: "Weekly limit", kind: "weekly", usedPercent, resetsAt: RESET }]));
  say(44);
  slot.append(control);
  await waitFor(() => expect(ring()!.getAttribute("stroke-dasharray")).toBe("44 100"));
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(ring()!.getAttribute("stroke-dasharray")).toBe("44 100");
  say(12);
  await waitFor(() => expect(ring()!.getAttribute("stroke-dasharray")).toBe("12 100"));
  control.remove();
  await waitFor(() => expect(ring()!.getAttribute("stroke-dasharray")).toBe("77 100"));
});

test("the share of the context stays within its limits", () => {
  expect(usageOf({ usedTokens: 84_400, modelContextWindow: 200_000 })).toEqual({ percent: 42, tokens: "84k / 200k" });
  expect(usageOf({ usedTokens: 300_000, modelContextWindow: 200_000 })!.percent).toBe(100);
  expect(usageOf({ usedTokens: 5, modelContextWindow: 0 })).toBeNull();
  expect(usageOf(null)).toBeNull();
});

test("a row of buttons bb drew anew gets the button again, and an open panel stays", async () => {
  open();
  fireEvent.click(button());
  document.querySelector("[data-promptbox-action-row]")!.outerHTML = `<div data-promptbox-action-row><div id="send"></div></div>`;
  await waitFor(() => expect(button()).not.toBeNull());
  expect(isOpen()).toBe(true);
});

test("a composer the plugin does not know stays bb's", () => {
  document.querySelector("[data-promptbox-action-row]")!.remove();
  expect(composerPlaces(document.body)).toBeNull();
  open();
  expect(oneLine()).toBe(false);
});

test("a composer that comes later gets the button", async () => {
  const composer = document.querySelector("[data-app-composer-role]")!;
  composer.remove();
  open();
  expect(oneLine()).toBe(false);
  const placed = vi.fn();
  window.addEventListener("composer-lines:slot", placed);
  document.body.append(composer);
  await waitFor(() => expect(button()).not.toBeNull());
  expect(oneLine()).toBe(true);
  expect(placed).toHaveBeenCalled();
  window.removeEventListener("composer-lines:slot", placed);
});

test("the layout stays while one of two chats is open", () => {
  const first = open();
  open({ threadId: "thr_2" });
  first.lifecycle.unmount();
  expect(oneLine()).toBe(true);
  cleanup();
  expect(oneLine()).toBe(false);
});

test("another plugin hears when its place comes and when it is gone", async () => {
  const seen: boolean[] = [];
  const look = () => void seen.push(document.querySelector('[data-composer-lines-slot="thr_1"]') !== null);
  window.addEventListener("composer-lines:slot", look);
  const chat = open();
  expect(seen.at(-1)).toBe(true);
  chat.lifecycle.unmount();
  await waitFor(() => expect(seen.at(-1)).toBe(false));
  window.removeEventListener("composer-lines:slot", look);
});

test("in a folded field the plus opens the field and then bb's own menu", async () => {
  open();
  const box = document.querySelector("[data-promptbox]")!;
  const own = document.createElement("button");
  own.setAttribute("aria-label", "Prompt actions");
  own.getClientRects = () => [{}] as never;
  const seen: string[] = [];
  for (const type of ["pointerdown", "pointerup", "click"]) own.addEventListener(type, () => seen.push(type));
  // bb draws its button once the field is open.
  box.addEventListener("focusin", () => setTimeout(() => document.querySelector("#send")!.append(own), 20));
  text().focus();
  fireEvent.click(document.querySelector(".composer-plus")!);
  await waitFor(() => expect(seen).toEqual(["pointerdown", "pointerup", "click"]));
});
