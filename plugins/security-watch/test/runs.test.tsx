// @vitest-environment jsdom
// The view inside bb's run list, on the real server half: bb, its list and the engine are stand-ins.
import { act, cleanup, fireEvent, render as mount, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { rpcContract } from "../contract";
import { plainText, runIdAt, type Scenario } from "../scripts/fixtures";
import { folders, put, start } from "./helpers";

/** The run whose opened view throws. */
const breaks = vi.hoisted(() => ({ id: "" }));
vi.mock("../run-view", async (original) => {
  const { RunDetails } = await original<typeof import("../run-view")>();
  return {
    RunDetails: (props: Parameters<typeof RunDetails>[0]) => {
      if (props.id === breaks.id) throw new Error("boom");
      return <RunDetails {...props} />;
    },
  };
});

const open: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  cleanup();
  for (const close of open.splice(0)) await close();
});

interface Line {
  key: string;
  text: string | null;
}
/** The markup of bb's run list, as its automations plugin draws it. */
function BbList({ lines }: { lines: Line[] }) {
  return (
    <div data-bb-plugin-root="" data-bb-plugin="automations">
      <div role="region" aria-label="Script contents">
        <pre>echo "Прогон 20300514T071500Z"</pre>
      </div>
      <div className="divide-y">
        {lines.map(({ key, text }) => (
          <div key={key} className="overflow-hidden rounded-sm">
            <div className="group/run">
              <span role="img" aria-label={text === null ? "Running" : "Succeeded"} />
              <span>Dec 19, 12:00</span>
            </div>
            {text === null ? null : <pre>{text}</pre>}
          </div>
        ))}
      </div>
    </div>
  );
}

const PAGE = { pluginId: "automations", path: "automations", subPath: "proj_demo/auto_demo" };
const lineOf = (record: Record<string, unknown>): Line => {
  const { output, error } = plainText(record);
  return { key: String(record.id), text: error ?? output };
};

interface Options {
  replies?: Record<string, unknown>;
  page?: typeof PAGE | null;
  lines?: (lines: Line[]) => Line[];
  before?: (state: string) => void;
  count?: number;
}

async function render(scenario: Scenario, { replies, page = PAGE, lines: change = (lines) => lines, before, count = 10 }: Options = {}) {
  const { state, repo } = folders(scenario, count);
  before?.(state);
  const { call, calls, harness } = await start(state, repo, replies);
  open.push(() => harness.lifecycle.dispose());
  const stored = readdirSync(join(state, "runs")).sort().reverse().map((name) => JSON.parse(readFileSync(join(state, "runs", name), "utf8")) as Record<string, unknown>);
  const lines = change(stored.map((record, index) => (index === 0 && record.status === "running" ? { key: "going", text: null } : lineOf(record))));
  const list = mount(<BbList lines={lines} />);
  const app = await loadPluginApp(() => import("../app"));
  const rpc = Object.fromEntries(Object.keys(rpcContract).map((method) => [method, (input: unknown) => call(method, input)]));
  const slot = renderSlot(app.appOverlays[0]!, {}, { rpc, context: { experimental_pluginPanel: page } });
  const commands = () => calls.map(({ args }) => args.slice(1));
  const texts = () => Array.from(list.container.querySelectorAll("pre")).filter((pre) => pre.closest("[data-security-watch-run], [role=region]") === null);
  const hidden = () => texts().map((pre) => getComputedStyle(pre).display === "none");
  /** Our rows in the order of the page: the two lines, and whether the row is open. */
  const rows = () => Array.from(document.querySelectorAll<HTMLElement>("[data-security-watch-run] > div > div > div > button[aria-expanded]"));
  const draw = (next: Line[] | null) => list.rerender(next === null ? <p>Loading runs</p> : <BbList lines={next} />);
  return { slot, state, list, lines, draw, commands, texts, hidden, rows, ids: stored.map(({ id }) => String(id)) };
}
const opened = (rows: HTMLElement[]) => rows.map((row) => row.getAttribute("aria-expanded") === "true");
const ready = (page: { rows: () => HTMLElement[] }, count: number) => waitFor(() => expect(page.rows()).toHaveLength(count));

it("replaces every text that has a record and leaves the others alone", async () => {
  const page = await render("waiting", { lines: (lines) => [...lines, { key: "old", text: "Опасного нет.\n\nПрогон 20200101T000000Z" }, { key: "other", text: "backup done" }] });
  await ready(page, 10);
  expect(page.hidden()).toEqual([...Array<boolean>(10).fill(true), false, false]);
  expect(page.rows()[1]!.textContent).toBe("Опасного нет. Новых находок: 1.342 пакета с сервера, 4 базы, подложенных дыр найдено 6 из 6");
  // Only the newest run that needs a look is open.
  expect(opened(page.rows())).toEqual([true, ...Array<boolean>(9).fill(false)]);
});

it("opens nothing in a list where all is well", async () => {
  const page = await render("clean");
  await ready(page, 10);
  expect(opened(page.rows())).toEqual(Array<boolean>(10).fill(false));
  fireEvent.click(page.rows()[0]!);
  const row = within(page.list.container);
  await row.findByText("Сервер ответил этому прогону");
  expect(opened(page.rows())[0]).toBe(true);
});

it("does nothing on other pages", async () => {
  for (const page of [null, { ...PAGE, subPath: "" }, { ...PAGE, subPath: "browse" }, { ...PAGE, pluginId: "tasks" }]) {
    const { slot, list, hidden } = await render("waiting", { page });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(hidden()).not.toContain(true);
    expect(slot.inspection.rpcCalls).toEqual([]);
    expect(list.container.querySelector("[data-security-watch-run]")).toBeNull();
    cleanup();
  }
});

it("follows the list through a reload and more rows, without doubles, and keeps what was opened", async () => {
  const page = await render("clean");
  await ready(page, 10);
  act(() => page.draw(page.lines.slice(0, 3)));
  await ready(page, 3);
  fireEvent.click(page.rows()[2]!);
  const log = await within(page.list.container).findByText("Прогон настоящий");
  // bb drops the whole list for a moment whenever a run ends.
  act(() => page.draw(null));
  expect(document.querySelector("[data-security-watch-run]")).toBeNull();
  act(() => page.draw(page.lines));
  await ready(page, 10);
  expect(opened(page.rows())).toEqual([false, false, true, ...Array<boolean>(7).fill(false)]);
  expect(log.isConnected).toBe(true);
  expect(document.querySelectorAll("[data-security-watch-run]")).toHaveLength(10);
  expect(page.hidden()).not.toContain(false);
});

it("forgets the runs that a shorter list no longer has", async () => {
  const page = await render("clean");
  await ready(page, 10);
  fireEvent.click(page.rows()[9]!);
  await within(page.list.container).findByText("Прогон настоящий");
  act(() => page.draw(page.lines.slice(0, 3)));
  await ready(page, 3);
  act(() => page.draw(page.lines));
  await ready(page, 10);
  // Open as it was left, but built anew.
  expect(opened(page.rows()).at(-1)).toBe(true);
  expect(page.hidden()).not.toContain(false);
});

it("shows the same run in two lists", async () => {
  const page = await render("clean", { lines: (lines) => [lines[0]!, { ...lines[0]!, key: "twin" }] });
  await ready(page, 2);
  expect(page.hidden()).toEqual([true, true]);
});

it("leaves no trace when the plugin goes", async () => {
  const page = await render("waiting");
  await ready(page, 10);
  act(() => page.slot.lifecycle.unmount());
  expect(document.querySelector("[data-security-watch-run]")).toBeNull();
  expect(page.hidden()).not.toContain(true);
  // And nothing of ours reacts any more.
  act(() => page.draw(page.lines.slice(0, 2)));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(document.querySelector("[data-security-watch-run]")).toBeNull();
});

it("gives the text back when a row breaks, and the other rows go on", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const page = await render("clean");
  await ready(page, 10);
  breaks.id = page.ids[1]!;
  fireEvent.click(page.rows()[1]!);
  await waitFor(() => expect(page.hidden()).toEqual([true, false, ...Array<boolean>(8).fill(true)]));
  breaks.id = "";
  fireEvent.click(page.rows()[0]!);
  await within(page.list.container).findByText("Прогон настоящий");
  quiet.mockRestore();
});

it("gives the text back when the record goes or breaks", async () => {
  const page = await render("clean");
  await ready(page, 10);
  put(page.state, "runs", page.ids[0]!, "{ half");
  rmSync(join(page.state, "runs", `${page.ids[1]}.json`));
  await new Promise((resolve) => setTimeout(resolve, 450));
  await page.slot.behavior.experimental_invalidateRpc(["runs"]);
  await waitFor(() => expect(page.hidden()).toEqual([false, false, ...Array<boolean>(8).fill(true)]));
});

it("leaves the page alone when it cannot make sense of it", async () => {
  const quiet = vi.spyOn(console, "warn").mockImplementation(() => {});
  const page = await render("clean");
  await ready(page, 10);
  const matches = vi.spyOn(Element.prototype, "closest").mockImplementation(() => {
    throw new Error("boom");
  });
  act(() => page.draw(page.lines.slice(0, 4)));
  await new Promise((resolve) => setTimeout(resolve, 20));
  matches.mockRestore();
  expect(document.querySelector("[data-security-watch-run]")).toBeNull();
  expect(page.hidden()).toEqual([false, false, false, false]);
  quiet.mockRestore();
});

it("shows the run that goes in the row where bb has no text yet", async () => {
  const page = await render("running");
  await ready(page, 11);
  expect(page.rows()[0]!.textContent).toBe("Идёт проверкаacme/shop: Пакеты…");
  // The row gets its text in the end, and the view moves to the run's own place.
  act(() => page.draw([{ key: "going", text: `Опасного нет.\n\nПрогон ${page.ids[0]}` }, ...page.lines.slice(1)]));
  await ready(page, 11);
  expect(document.querySelectorAll("[data-security-watch-run]")).toHaveLength(11);
  expect(page.hidden()[0]).toBe(true);
});

it("deploys a fix only after the second yes, and only once", async () => {
  const page = await render("waiting");
  const id = readdirSync(join(page.state, "fixes")).sort().at(-1)!.replace(".json", "");
  const list = within(page.list.container);
  fireEvent.click(await list.findByRole("button", { name: "Выкатить" }));
  const dialog = within(await within(document.body).findByRole("dialog"));
  expect(page.commands()).toEqual([]);
  const yes = dialog.getByRole("button", { name: "Выкатить" });
  fireEvent.click(yes);
  fireEvent.click(yes);
  await waitFor(() => expect(page.commands()).toEqual([["approve", id]]));
  expect((await list.findByRole<HTMLButtonElement>("button", { name: "Отклонить правку", hidden: true })).disabled).toBe(true);
  expect(list.queryByRole("alert")).toBeNull();
});

it("refuses a fix in one click and shows why the engine did not take it", async () => {
  const page = await render("waiting", { replies: { reject: new Error("нет") } });
  const list = within(page.list.container);
  fireEvent.click(await list.findByRole("button", { name: "Отклонить правку" }));
  expect((await list.findByRole("alert")).textContent).not.toBe("");
  expect(page.commands()).toHaveLength(1);
  expect(list.getByRole<HTMLButtonElement>("button", { name: "Выкатить" }).disabled).toBe(false);
});

it("puts a fix whose run has no row into the newest row, with the run's time", async () => {
  const page = await render("waiting", { lines: (lines) => lines.slice(1) });
  await ready(page, 9);
  expect(page.rows()[0]!.textContent).toContain("Нужно твоё решение");
  expect(opened(page.rows()).slice(0, 2)).toEqual([true, false]);
  const list = within(page.list.container);
  await list.findByRole("button", { name: "Выкатить" });
  list.getByText(/^Нашёл прогон .+, его нет в этом списке\.$/);
});

it("draws hostile text as text and opens only https links", async () => {
  const at = Date.now() - 60_000;
  const id = runIdAt(at);
  const page = await render("clean", {
    before: (state) =>
      put(state, "runs", id, {
        id, status: "ok", verdict: "danger", startedAt: new Date(at).toISOString(), finishedAt: new Date(at + 1000).toISOString(), headline: "<b>жирный</b>", proof: [{ title: "<i>косой</i>", status: "sideways", note: "n" }],
        targets: [{ id: "x", name: "repo", path: "/x", checks: [{ id: "new-check", title: "Новая проверка", status: "sideways", scope: "всё" }] }],
        news: { seen: 1, items: [{ title: "Опасная ссылка <script>alert(1)</script>", url: "javascript:alert(1)" }] },
        findings: [
          { key: "a", component: '<img src=x onerror="alert(1)">', severity: "apocalyptic", decision: "shrug", title: "t", reason: "r", url: "javascript:alert(1)" },
          { key: "b", component: "ok-link", severity: "low", decision: "silent", ids: ["DEMO-1"], url: "https://example.com/advisory" },
        ],
      }),
  });
  const list = within(page.list.container);
  await list.findByText("<b>жирный</b>");
  await list.findByText('<img src=x onerror="alert(1)">');
  list.getByText("<i>косой</i>");
  list.getByText("apocalyptic");
  const row = document.querySelector("[data-security-watch-run]")!;
  expect(row.querySelector("img, b, i, script, iframe")).toBeNull();
  fireEvent.click(list.getByRole("button", { name: /^Без сообщения/ }));
  expect(Array.from(row.querySelectorAll("a")).map((link) => link.getAttribute("href"))).toEqual(["https://example.com/advisory"]);
});

it("reads a step's log only when it is opened", async () => {
  const page = await render("waiting", { lines: (lines) => lines.slice(7, 8) });
  const list = within(page.list.container);
  await list.findByText("Откатили");
  const asked = () => page.slot.inspection.rpcCalls.filter(({ method }) => method === "log_get").length;
  expect(asked()).toBe(0);
  fireEvent.click(list.getAllByRole("button", { name: "Журнал" })[0]!);
  await waitFor(() => expect(asked()).toBe(1));
});
