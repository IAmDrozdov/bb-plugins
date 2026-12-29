// «Оптимизировать»: numbers put to what can be let go, what is at its limit, and what a choice frees.
import { describe, expect, it } from "vitest";
import { createOptimize } from "./optimize";
import { buildOptimize, freed, groupItems, limitOf, presetModes, type OptimizeItem, type Relief } from "./optimize-model";
import type { Snapshot } from "./system";

const GIB = 1024 ** 3;
const machine: Snapshot["machine"] = { cores: 10, cpu: 5, memTotal: 16 * GIB, memUsed: 10 * GIB, memWired: null, memCompressed: null, memCached: null, swapUsed: 0, pressure: "normal", gpu: 92 };
const snapshot = (over: Partial<Snapshot["machine"]> = {}): Snapshot => ({
  at: 1,
  machine: { ...machine, ...over },
  hasGpu: true,
  processes: new Map([
    [1, { cpu: 150, mem: 4 * GIB, gpu: 50 }],
    [2, { cpu: 40, mem: GIB, gpu: 20 }],
    [3, { cpu: 100, mem: GIB, gpu: 0 }],
    [4, { cpu: 60, mem: GIB, gpu: 0 }],
    [5, { cpu: 10, mem: 2 * GIB, gpu: 5 }],
  ]),
});
const offered = (id: string, kind: OptimizeItem["kind"], pids: number[], over: Partial<Relief["items"][number]> = {}): Relief["items"][number] => ({ id, kind, title: id, depth: 0, working: true, stands: [], owner: null, can: ["keep", "soft", "stop"], presets: { work: "soft", game: "stop" }, pids, cpu: 0, mem: 0, ...over });
const relief: Relief = {
  supported: true,
  game: { key: "1@x", name: "Acme Quest", pids: [1] },
  on: null,
  busy: null,
  problems: [],
  items: [offered("window", "window", [2]), offered("thread:a", "thread", [3], { cpu: 20, mem: GIB }), offered("app:chat", "app", [5, 3])],
};

describe("buildOptimize", () => {
  it("adds up each thing, counts a process once and leaves the game out of the rest", () => {
    const view = buildOptimize(relief, snapshot());
    expect(view.items.map(({ id, cpu, mem, gpu }) => [id, cpu, mem / GIB, gpu])).toEqual([["window", 40, 1, 20], ["thread:a", 120, 2, 0], ["app:chat", 10, 2, 5]]);
    expect(view.load).toEqual({ cpu: 2.1, mem: 6 * GIB, gpu: 25 });
    expect(view.items[0]).not.toHaveProperty("pids");
  });

  it("does not count slowed work as work of the fast cores", () => {
    const rows = [{ id: "thread:b", kind: "thread" as const, mode: "soft" as const, title: "b", at: 1, error: null, held: false, pids: [4] }];
    expect(buildOptimize({ ...relief, on: { since: 1, game: null, before: null, rows } }, snapshot()).load!.cpu).toBeCloseTo(1.5);
  });

  it("works without a sample", () => {
    expect(buildOptimize(relief, null)).toMatchObject({ available: true, load: null, limit: null, machine: null });
  });
});

it("names what is at its limit, a machine out of memory first", () => {
  const of = (over: Partial<Snapshot["machine"]>) => limitOf({ ...machine, ...over });
  expect([of({}), of({ pressure: "critical" }), of({ gpu: 40, pressure: "warn" }), of({ gpu: 40, cpu: 8.5 }), of({ gpu: null })]).toEqual(["gpu", "mem", "mem", "cpu", null]);
});

it("slowing frees the fast cores only, ending frees memory too, and still pictures the GPU", () => {
  const { items, load } = buildOptimize(relief, snapshot());
  const work = new Map(presetModes(items, "work").map(({ id, mode }) => [id, mode]));
  expect(freed(items, (item) => work.get(item.id)!, load!)).toEqual({ cpu: 1.3, mem: 0, gpu: 20 });
  expect(freed(items, (item) => (item.kind === "window" ? "keep" : "stop"), load!)).toEqual({ cpu: 1.3, mem: 4 * GIB, gpu: 5 });
  expect(freed(items, () => "stop", { cpu: 1, mem: GIB, gpu: null })).toEqual({ cpu: 1, mem: GIB, gpu: null });
});

it("puts first the group that frees what is at its limit, and keeps the order of threads", () => {
  const { items } = buildOptimize({ ...relief, items: [...relief.items, offered("thread:b", "thread", [4]), offered("app:big", "app", [], { mem: 9 * GIB })] }, snapshot());
  expect(groupItems(items, "gpu").map((group) => group.kind)).toEqual(["window", "app", "thread"]);
  const mem = groupItems(items, "mem");
  expect(mem[0]!.items.map((item) => item.id)).toEqual(["app:big", "app:chat"]);
  expect(mem[1]!.items.map((item) => item.id)).toEqual(["thread:a", "thread:b"]);
});

describe("createOptimize", () => {
  const setup = (answer: (method: string, input: unknown) => unknown) => {
    const calls: [string, unknown][] = [];
    const optimize = createOptimize({
      call: async (method, input, output) => {
        calls.push([method, input]);
        return output.parse(answer(method, input));
      },
      snapshot: async ({ shares }) => ({ ...snapshot(), hasGpu: shares }),
    });
    return { optimize, calls };
  };
  const absent = (code: string) => () => {
    throw Object.assign(new Error("no"), { code });
  };

  it("is not available without the running-now plugin or with an old one, and other failures are told", async () => {
    for (const code of ["plugin_not_found", "plugin_not_running", "unknown_method"]) {
      expect((await setup(absent(code)).optimize.view()).available).toBe(false);
      expect((await setup(absent(code)).optimize.state()).available).toBe(false);
    }
    await expect(setup(absent("handler_error")).optimize.view()).rejects.toThrow("no");
  });

  it("turns a preset into choices and sends what everything took before", async () => {
    const { optimize, calls } = setup((method) => (method === "relief" ? relief : { started: true }));
    await optimize.apply({ choices: null, preset: "work" });
    expect(calls[1]).toEqual(["relief_apply", { choices: [{ id: "window", mode: "soft", working: true }, { id: "thread:a", mode: "soft", working: true }, { id: "app:chat", mode: "soft", working: true }], before: { cpu: 2.1, mem: 6 * GIB, gpu: 25 } }]);
  });

  it("starts nothing when everything stays", async () => {
    const { optimize, calls } = setup(() => relief);
    expect(await optimize.apply({ choices: [{ id: "window", mode: "keep" }], preset: null })).toEqual({ started: false });
    expect(calls.map(([method]) => method)).toEqual(["relief"]);
  });
});
