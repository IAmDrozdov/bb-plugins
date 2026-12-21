// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

const thread = {
  id: "thr_parent",
  projectId: "proj_1",
  parentThreadId: null,
  parentNotifications: "auto",
  archivedAt: null,
  pinnedAt: null,
  sectionId: null,
  isUnread: false,
  isHidden: false,
  status: "idle",
  environment: { id: "env_1", path: "/tmp/repo", status: "ready", hostLifecycle: "active" },
} as const;

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
});
afterEach(cleanup);

async function load() {
  const app = await loadPluginApp(() => import("./app"));
  const action = app.threadActions[0]!;
  const item = (over: object = {}) =>
    action.item({ thread: { ...thread, ...over }, data: undefined } as never);
  return { app, action, item };
}

it("offers a child action on live threads only", async () => {
  const { action, item } = await load();
  expect(action).toMatchObject({ id: "create", icon: "CornerDownRight" });
  expect(item()).toMatchObject({ label: "New subthread", icon: "CornerDownRight" });
  expect(item({ archivedAt: 1 })).toBeNull();
  expect(item({ isHidden: true })).toBeNull();
});

it("creates a child in the parent's environment and closes", async () => {
  const { app, item } = await load();
  const spawn = vi.fn(async (_args: object) => ({ id: "thr_child" }));
  renderSlot(app.appOverlays[0]! as never, {} as never, { sdk: { threads: { spawn } } } as never);
  expect(screen.queryByRole("dialog")).toBeNull();

  await act(async () => item()!.run({ requestRename() {} }));
  expect(screen.getByRole("dialog", { name: "New subthread" })).toBeTruthy();
  fireEvent.change(screen.getByTestId("bb-new-thread-composer-input"), { target: { value: "Check it" } });
  fireEvent.click(screen.getByTestId("bb-new-thread-composer-submit"));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(spawn).toHaveBeenCalledOnce();
  expect(spawn.mock.calls[0]![0]).toMatchObject({
    parentThreadId: "thr_parent",
    projectId: "proj_1",
    environment: { type: "reuse", environmentId: "env_1" },
    input: [{ type: "text", text: "Check it" }],
  });
});

it("leaves the environment to bb when the parent's is gone", async () => {
  const { app, item } = await load();
  renderSlot(app.appOverlays[0]! as never, {} as never, {} as never);
  const environment = { ...thread.environment, path: null };
  await act(async () => item({ environment })!.run({ requestRename() {} }));
  const composer = screen.getByTestId("bb-new-thread-composer-input").parentElement!;
  expect(screen.getByText("Choose an environment below")).toBeTruthy();
  expect(composer.dataset.defaultEnvironment).toBe("");
});
