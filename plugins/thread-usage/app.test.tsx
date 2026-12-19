// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import type { Report, Thread } from "./schema";

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
});
afterEach(cleanup);

const base: Thread = {
  id: "root",
  title: "Main thread",
  parent: null,
  provider: "codex",
  status: "idle",
  hidden: false,
  archived: false,
  notes: [],
  turns: [{ model: "gpt", start: 100, end: 500, state: "completed" }],
  tools: [],
  calls: [
    {
      model: "gpt",
      start: 100,
      end: 200,
      action: "search",
      source: "codex",
      tokens: { input: 100, read: 70, write: 0, output: 20, reasoning: 2, total: 120 },
    },
  ],
};
const data: Report = {
  threads: [base, { ...base, id: "child", title: "Child thread", parent: "root", archived: true }],
  workflows: [
    {
      id: "wf",
      owner: "root",
      name: "Code review",
      start: 100,
      end: 500,
      steps: [],
      status: "succeeded",
      workers: ["child"],
      phases: ["Review", "Check"],
    },
  ],
  at: 600,
  notes: [],
};

test("opens usage for the selected row, switches scope, drills into calls and refreshes", async () => {
  const app = await loadPluginApp(() => import("./app"));
  expect(app.tabs[0]).toMatchObject({
    title: "Thread usage",
    availability: "action",
    context: { kind: "thread" },
  });
  const action = app.threadActions[0].item({ thread: { id: "root", archivedAt: 10 } } as never)!;
  expect(action.label).toBe("Thread usage");
  const usage = vi.fn(async (_input: { threadId: string }) => data);
  renderSlot(app.appOverlays[0] as never, {} as never, { rpc: { usage } } as never);
  expect(usage).not.toHaveBeenCalled();
  await act(async () => {
    await action.run({} as never);
  });
  expect(screen.getByRole("dialog", { name: "Thread usage" })).toBeTruthy();
  expect(screen.getByText("240", { selector: "b" })).toBeTruthy();
  expect(usage.mock.calls[0]?.[0]).toEqual({ threadId: "root" });
  fireEvent.click(screen.getByRole("button", { name: /Workflows/ }));
  expect(screen.getByText("Code review")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Thread scope"), { target: { value: "child" } });
  expect(screen.getByText("120")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "LLM calls" }));
  expect(screen.getByText("gpt · search")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(usage).toHaveBeenCalledTimes(2));
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
