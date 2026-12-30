// @vitest-environment jsdom
import { cleanup, fireEvent } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { badgeLabel } from "../badge";
import { readFlow } from "../flow";
import plugin from "../server";
import type { FileFact, TaskDetail, View } from "../shared";
import { stringsFor } from "../strings";

const CYRILLIC = /[а-яё]/i;
const START = Date.now() - 65 * 60_000;
const COMMAND = ": > bench.log; bash bench.sh > bench.log 2>&1 && python3 report.py & sleep 5";

const task: TaskDetail = {
  itemId: "i1", kind: "command", description: "Search benchmark, 20 runs", command: COMMAND, agentLabel: null, startedAt: START,
  endedAt: null, state: "running", exitCode: null, summary: null, error: null, stoppable: true, usage: null,
};
const thread = (commands: number) => ({ id: "thr_1", activity: { backgroundCommands: commands, backgroundAgents: 0 } });

beforeEach(() => {
  // jsdom lays nothing out, and the diagram waits for a width.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openTab(language: string | undefined, detail: TaskDetail = task) {
  const app = await loadPluginApp(() => import("../app"));
  const flow = readFlow(COMMAND, { cwd: "/repo" });
  const facts = flow.files.map((file): FileFact => ({ status: file.label === "report.py" ? "missing" : "text", path: file.path, shown: file.path!, size: 1946, modifiedAt: START + 60_000, ageMs: 1_000 }));
  const view: View = { task: detail, output: { kind: "command", chunk: { found: true, text: "", cursor: 0, reset: true, skippedBytes: 0 } }, outputError: null, files: { facts, texts: [] }, flowKey: "k" };
  return renderSlot(app.tabs.find((tab) => tab.id === "task")! as never, { threadId: "thr_1", params: { threadId: "thr_1", itemId: "i1" } } as never, {
    settings: language === undefined ? {} : { language },
    sidebarThreads: { status: "ready", threads: [thread(1)], projects: [] } as never,
    rpc: { view: () => view, flow: () => ({ flow, key: "k", hostId: "host_1" }), tasks: () => ({ threads: {} }) },
  });
}

/** Everything a reader or a screen reader gets. */
const said = (root: ParentNode) =>
  [root.textContent ?? "", ...Array.from(root.querySelectorAll("*")).flatMap((each) => ["title", "aria-label"].map((name) => each.getAttribute(name) ?? ""))].join("\n");

describe("the task tab", () => {
  it("is in English until another language is chosen", async () => {
    const slot = await openTab(undefined);
    await slot.findByText("clear the file");
    expect(slot.getAllByRole("status")[0]!.textContent).toBe("Running · 1h 5m");
    fireEvent.click(slot.getByRole("button", { name: "Stop" }));
    await slot.findByText("Stop the background command?");
    const all = said(document.body);
    for (const text of ["Task output", "1.9 KB · writing", "no longer there", "in background", "If the previous step succeeded", "Show this step in the command", "Cancel"]) expect(all).toContain(text);
    expect(all).not.toMatch(CYRILLIC);
  });

  it("is in Russian when that is chosen", async () => {
    const slot = await openTab("ru");
    await slot.findByText("очистить файл");
    expect(slot.getAllByRole("status")[0]!.textContent).toBe("Выполняется · 1 ч 5 мин");
    fireEvent.click(slot.getByRole("button", { name: "Остановить" }));
    await slot.findByText("Остановить фоновую команду?");
    const all = said(document.body);
    for (const text of ["Вывод задачи", "1,9 КБ · пишется", "файла уже нет", "в фоне", "Если предыдущий шаг удался", "Отмена"]) expect(all).toContain(text);
  });
});

describe("the rest", () => {
  it("offers the tab once, titled in the chosen language", async () => {
    const app = await loadPluginApp(() => import("../app"));
    expect(app.tabs.map(({ id, title }) => [id, title])).toEqual([["task", "Background tasks"], ["task-ru", "Фоновые задачи"]]);
    for (const [language, shown] of [["en", ["task"]], ["ru", ["task-ru"]]] as const) {
      const offered: string[] = [];
      const Launcher = () => {
        for (const tab of app.tabs) if (tab.useVisible!({ threadId: "thr_1" } as never)) offered.push(tab.id);
        return null;
      };
      renderSlot({ component: Launcher } as never, {} as never, { settings: { language }, sidebarThreads: { status: "ready", threads: [thread(1)], projects: [] } as never });
      expect([...new Set(offered)]).toEqual(shown);
      cleanup();
    }
  });

  it("names the sidebar rows in the chosen language", async () => {
    const app = await loadPluginApp(() => import("../app"));
    for (const [language, group, row] of [["en", "Background tasks of this thread", "Build, background command"], ["ru", "Фоновые задачи треда", "Build, фоновая команда"]] as const) {
      const list = document.createElement("div");
      list.innerHTML = '<div data-bb-plugin="thread-list"><div data-sidebar-windowed-item=""><div data-sidebar-rename-row="" style="padding-left: 8px"><a data-sidebar-thread-id="thr_1" href="#">Search</a></div></div></div>';
      document.body.append(list);
      const slot = renderSlot(app.appOverlays.find((each) => each.id === "sidebar-tasks")!, {}, {
        settings: { language },
        sidebarThreads: { status: "ready", threads: [thread(1)], projects: [] } as never,
        rpc: { tasks: () => ({ threads: { thr_1: [{ itemId: "i1", kind: "command", description: "Build", startedAt: START, stoppable: true }] } }) },
      });
      expect((await slot.findByRole("button", { name: row })).closest("[role=group]")!.getAttribute("aria-label")).toBe(group);
      cleanup();
      list.remove();
    }
  });

  it("answers from the server in the chosen language", async () => {
    for (const [language, message] of [["en", "The task has already ended."], ["ru", "Задача уже завершилась."]] as const) {
      const { bb, harness } = createFakePluginHost({
        pluginId: "background-tasks",
        settings: { language },
        sdk: { threads: { experimental_backgroundTasks: { list: async () => ({ backgroundTasks: [] }) } } } as never,
      });
      plugin(bb);
      expect(await harness.behavior.callRpc("stop", { threadId: "thr_1", itemId: "gone" })).toEqual({ stopped: false, message });
    }
  });

  it("counts in the badge the way of each language", () => {
    expect(badgeLabel(1, 2, stringsFor("en"))).toBe("1 background command, 2 background agents");
    expect(badgeLabel(1, 2, stringsFor("ru"))).toBe("фоновых команд: 1, фоновых агентов: 2");
  });

  it("has no word of one language in the other's table", () => {
    const texts = (value: unknown): string[] => (typeof value === "string" ? [value] : typeof value === "function" ? [String(value(1, 2, 3))] : Object.values(value as object).flatMap(texts));
    expect(texts(stringsFor("en")).filter((text) => CYRILLIC.test(text))).toEqual([]);
    const { language, number, ...ru } = stringsFor("ru");
    expect(texts(ru).filter((text) => !CYRILLIC.test(text))).toEqual([]);
  });
});
