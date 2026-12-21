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

test("the overview drills into one thread and keeps the original timeline controls", async () => {
  const { render } = await import("@testing-library/react");
  const { Dashboard } = await import("./dashboard");
  const focus = vi.fn();
  render(<Dashboard data={data} open={vi.fn()} set={focus} selected="" />);
  const child = screen.getByRole("button", { name: /Child thread/ });
  expect(child.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(child);
  expect(child.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Focus timeline" }));
  expect(focus).toHaveBeenCalledWith("child");
  expect(screen.getByRole("button", { name: "Timeline" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getAllByRole("button", { name: /Turn 1/ })).toHaveLength(2);
});

test("native workflow rows keep the phase, ignore bb buttons and distinguish duplicate labels", async () => {
  const { linkRows } = await import("./workflow-card");
  const pane = document.createElement("section");
  const row = '<div><span data-icon-root></span><span title="Check">Check</span></div>';
  pane.innerHTML = `<section aria-label="Workflow">
    <button aria-expanded="true" aria-label="Workflow: Build"></button>
    <div data-detail-scroll><div data-detail-scroll-area="base">
      <button aria-expanded="true"><span>Test</span><span>1/2</span></button>
      <div>${row}${row}<button><span data-icon-root></span><span title="Other">Other</span></button></div>
    </div></div></section><div>${row}</div>`;
  const linked = [...linkRows(pane, "parent")];
  expect(linked).toHaveLength(2);
  expect(linked[1][1].target).toEqual({ kind: "card", name: "Build", phase: "Test", occurrence: 1 });
  expect(linked[0][0].tabIndex).toBe(0);
  expect(linkRows(pane, "parent").size).toBe(2);
  pane.querySelector("button")?.setAttribute("aria-expanded", "false");
  expect(linkRows(pane, "parent").size).toBe(0);
});

test("the workflow inspector loads on demand and shows plain text in both directions", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const workflow = {
    ...data.workflows[0],
    snapshotSeq: 5,
    steps: [
      {
        label: "Compare",
        index: 1,
        phase: "Review",
        status: "done",
        model: "example",
        providerRetryAttempts: 0,
        cached: false,
        childThreadId: null,
        createdAt: 100,
        startedAt: 100,
        finishedAt: 300,
      },
    ],
  };
  const agent = vi.fn(async () => ({
    status: "done",
    cached: false,
    input: "Review the changes",
    output: "<b>Passed</b>",
  }));
  renderSlot(
    app.tabs[0] as never,
    { threadId: "root" } as never,
    {
      rpc: { usage: async () => ({ ...data, workflows: [workflow] }), agent },
    } as never,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Workflows" }));
  expect(agent).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Compare/ }));
  expect(await screen.findByText("Review the changes")).toBeTruthy();
  expect(agent).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Output" }));
  expect(screen.getByText("<b>Passed</b>").tagName).toBe("PRE");
  expect(agent).toHaveBeenCalledTimes(1);
});
