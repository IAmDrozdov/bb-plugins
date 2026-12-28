// @vitest-environment jsdom
// The «Система» card: three tabs, rows in launch order, unfolding, search, holding a moment, the memory map.
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, expect, it } from "vitest";
import type { SystemNode, SystemView } from "./server";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const T = 1_000_000;
const SAMPLES = [T - 10_000, T - 5_000, T];

const leaf = (key: string, name: string, cpu: number, mem: number, extra: Partial<SystemNode> = {}): SystemNode => ({
  key,
  name,
  via: null,
  pid: 1,
  count: 1,
  cpu,
  mem,
  gpu: null,
  children: [],
  ...extra,
});

function view(at = T): SystemView {
  const held = at !== T;
  return {
    samples: SAMPLES,
    cpu: [0.5, 2.5, 1],
    memUsed: [8 * GIB, 9 * GIB, 8 * GIB],
    at,
    memAt: T,
    machine: { cores: 8, cpu: held ? 2.5 : 1, memTotal: 16 * GIB, memUsed: 8 * GIB, memWired: 2 * GIB, memCompressed: GIB, memCached: 3 * GIB, swapUsed: 0, pressure: "normal", gpu: null },
    nodes: [
      leaf("g:Editor", "Editor", held ? 150 : 60, 3 * GIB, {
        pid: 100,
        count: 3,
        cpuSeries: [10, 150, 60],
        memSeries: [3072, 3072, 3072],
        children: [
          leaf("p:110:agent", "agent", 40, GIB, {
            pid: 110,
            count: 2,
            children: [leaf("p:110:agent>acme-mcp", "acme-mcp", 5, 100 * MIB, { via: "node", pid: 4242 })],
          }),
        ],
      }),
      leaf("g:Browser", "Browser", held ? 20 : 90, 2 * GIB, { pid: null, count: 12, cpuSeries: [80, 20, 90], memSeries: [2048, 2048, 2048] }),
      leaf("g:cron", "cron", 0, 2 * MIB, { pid: 50, cpuSeries: null, memSeries: null }),
    ],
    error: null,
    footprintMs: 15_000,
    background: true,
  };
}

async function render(tab?: string) {
  if (tab) localStorage.setItem("today.tab.system", tab);
  const app = await loadPluginApp(() => import("./app"));
  const slot = renderSlot(
    app.navPanels[0]!,
    { subPath: "" },
    { rpc: { system_view: ({ at }: { at: number | null }) => view(at ?? T) } } as never,
  );
  const card = await slot.findByRole("region", { name: "Система" });
  const calls = () => slot.inspection.rpcCalls.filter((call) => call.method === "system_view").map((call) => call.input as { at: number | null; open: string[]; series: boolean });
  const order = (panel: HTMLElement) =>
    Array.from(panel.querySelectorAll<HTMLElement>(".today-sys-list > div > div > [data-key]")).map((row) => row.dataset.key);
  return { slot, card, calls, order };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("replaces the disk card with «Система»: load, memory and disk as tabs", async () => {
  const { slot, card } = await render();
  expect(within(card).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Нагрузка", "Память", "Диск"]);
  expect(slot.queryByRole("region", { name: "Диск" })).toBeNull();
  const load = await within(card).findByRole("tabpanel", { name: "Нагрузка" });
  await within(load).findByText("CPU 1,00 из 8 ядер · RAM 8,0 из 16 ГБ");
});

it("lists rows by CPU and unfolds a row into what it started, asking for their series", async () => {
  const { card, calls, order } = await render();
  const load = await within(card).findByRole("tabpanel", { name: "Нагрузка" });
  await within(load).findByText("Browser");
  expect(order(load)).toEqual(["g:Browser", "g:Editor", "g:cron"]);
  within(load).getByText("12 процессов");
  within(load).getByText("90,0 %");

  fireEvent.click(within(load).getByRole("button", { name: "Сортировать: RAM" }));
  expect(order(load)).toEqual(["g:Editor", "g:Browser", "g:cron"]);

  fireEvent.click(within(load).getByRole("button", { name: /^Editor,/ }));
  await waitFor(() => expect(calls().at(-1)!.open).toEqual(["g:Editor"]));
  await within(load).findByText("agent");
  within(load).getByText("PID 110 · 2 процесса");
  fireEvent.click(await within(load).findByRole("button", { name: /^agent,/ }));
  await within(load).findByText("acme-mcp");
  within(load).getByText("node · PID 4242");
});

it("finds a process by name or pid inside folded rows", async () => {
  const { card } = await render();
  const load = await within(card).findByRole("tabpanel", { name: "Нагрузка" });
  await within(load).findByText("Browser");
  fireEvent.change(within(load).getByRole("searchbox", { name: "Поиск по имени или PID" }), { target: { value: "4242" } });
  await within(load).findByText("acme-mcp");
  expect(within(load).queryByText("Browser")).toBeNull();
  // A row the search unfolded folds by hand.
  const agent = await within(load).findByRole("button", { name: /^agent,/ });
  expect(agent.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(agent);
  expect(agent.getAttribute("aria-expanded")).toBe("false");
  fireEvent.keyDown(within(load).getByRole("searchbox"), { key: "Escape" });
  await within(load).findByText("Browser");
});

it("holds a moment with «Пауза» or at the CPU peak, and goes back to now", async () => {
  const { card, calls } = await render();
  const load = await within(card).findByRole("tabpanel", { name: "Нагрузка" });
  await within(load).findByText("Browser");

  fireEvent.click(within(load).getByRole("button", { name: /Пик CPU/ }));
  await waitFor(() => expect(calls().at(-1)!.at).toBe(T - 5_000));
  await within(load).findByText("150 %");
  within(load).getByText(/^Момент /);
  within(load).getByText("CPU 2,50 из 8 ядер · RAM 8,0 из 16 ГБ");

  fireEvent.click(within(load).getByRole("button", { name: /Сейчас/ }));
  await waitFor(() => expect(calls().at(-1)!.at).toBeNull());
  fireEvent.click(within(load).getByRole("button", { name: /Пауза/ }));
  await waitFor(() => expect(calls().at(-1)!.at).toBe(T));
});

it("previews a past moment from the series while the pointer is over the axis", async () => {
  const { card } = await render();
  const load = await within(card).findByRole("tabpanel", { name: "Нагрузка" });
  await within(load).findByText("Browser");
  const ruler = within(load).getByRole("slider", { name: "Момент на графиках CPU" });
  ruler.getBoundingClientRect = () => ({ left: 0, width: 1000, top: 0, height: 20, right: 1000, bottom: 20, x: 0, y: 0, toJSON: () => ({}) });
  // Ten minutes across 1000 px: the sample 10 s back sits about 17 px from the right.
  act(() => {
    fireEvent.pointerMove(ruler, { clientX: 983, pointerType: "mouse" });
  });
  await within(load).findByText("10,0 %");
  within(load).getByText("80,0 %");
  act(() => {
    fireEvent.pointerLeave(ruler);
  });
  await within(load).findByText("90,0 %");
});

it("maps memory by tiles and opens a tile into its processes", async () => {
  const { card } = await render("Память");
  const memory = await within(card).findByRole("tabpanel", { name: "Память" });
  await within(memory).findByText("Занято 8,0 из 16 ГБ");
  within(memory).getByText("Давление памяти: норма");
  const map = within(memory).getByRole("group", { name: "Память по процессам" });
  fireEvent.click(within(map).getByRole("button", { name: /^Editor: 3 ГБ/ }));
  const crumbs = within(memory).getByRole("navigation", { name: "Где на карте" });
  // Focus follows into the opened level instead of dropping to the page.
  expect(document.activeElement).toBe(await within(crumbs).findByRole("button", { name: "Editor" }));
  await within(memory).findByText("agent");
  expect(within(memory).queryByText("Browser")).toBeNull();
  fireEvent.click(within(crumbs).getByRole("button", { name: "Все процессы" }));
  await within(memory).findByText("Browser");
});

it("reads nothing while the disk tab is the one shown", async () => {
  const { card, calls } = await render("Диск");
  await within(card).findByRole("tabpanel", { name: "Диск" });
  await act(async () => new Promise((done) => setTimeout(done, 50)));
  expect(calls()).toHaveLength(0);
});

it("shows who uses the GPU, and sorts by it", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const now = view();
  const nodes = now.nodes.map((node) => ({ ...node, gpu: node.name === "Browser" ? 40 : 0 }));
  const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, { rpc: { system_view: () => ({ ...now, machine: { ...now.machine!, gpu: 91 }, nodes }) } } as never);
  const load = within(await slot.findByRole("region", { name: "Система" })).getByRole("tabpanel", { name: "Нагрузка" });
  await within(load).findByText("CPU 1,00 из 8 ядер · Видеокарта 91 % · RAM 8,0 из 16 ГБ");
  within(load).getByText("40,0 %");
  fireEvent.click(within(load).getByRole("button", { name: "Сортировать: Видео" }));
  expect(load.querySelector("[data-key]")!.getAttribute("data-key")).toBe("g:Browser");
});
