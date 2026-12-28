// The server side of «Система»: CPU from deltas, memory reads by cadence, the ten-minute window, moments and series.
import { describe, expect, it } from "vitest";
import type { Process, Sample } from "./system-model";
import { createSystem, FOOTPRINT_IDLE_MS, FOOTPRINT_WATCHED_MS, SAMPLE_MS, WINDOW_MS } from "./system";

const MIB = 1024 ** 2;

function process(pid: number, ppid: number, comm: string, cpuTime: number, extra: Partial<Process> = {}): Process {
  return { pid, ppid, comm, cpuTime, pcpu: 0, rss: 10 * MIB, script: null, ...extra };
}

function harness(options: { background?: boolean; hostSkewMs?: number } = {}) {
  let now = 1_000_000;
  let processes: Process[] = [process(1, 0, "/sbin/launchd", 0)];
  let busy = 0;
  let footprint: [number, number][] | null = null;
  let gpu: Sample["gpu"] = null;
  let fail: string | null = null;
  const asked: boolean[] = [];
  const warnings: string[] = [];
  const system = createSystem({
    now: () => now,
    background: async () => options.background ?? false,
    warn: (message) => warnings.push(message),
    wait: async (ms) => {
      now += ms;
    },
    sample: async (input): Promise<Sample> => {
      asked.push(input.footprint);
      if (fail !== null) throw new Error(fail);
      return {
        at: now + (options.hostSkewMs ?? 0),
        processes,
        footprint: input.footprint ? footprint : null,
        gpu: input.gpu ? gpu : null,
        machine: {
          cores: 4,
          cpuBusy: busy,
          cpuAll: now * 4,
          memTotal: 16 * 1024 * MIB,
          memUsed: 8 * 1024 * MIB,
          memWired: 2 * 1024 * MIB,
          memCompressed: 1024 * MIB,
          memCached: 4 * 1024 * MIB,
          swapUsed: 0,
          pressure: "normal",
        },
      };
    },
  });
  return {
    system,
    asked,
    warnings,
    advance: (ms: number, cpuMs = 0) => {
      now += ms;
      busy += cpuMs;
    },
    set: (next: Process[]) => {
      processes = [process(1, 0, "/sbin/launchd", 0), ...next];
    },
    setFootprint: (next: [number, number][] | null) => {
      footprint = next;
    },
    setGpu: (next: Sample["gpu"]) => {
      gpu = next;
    },
    setFail: (message: string | null) => {
      fail = message;
    },
    now: () => now,
  };
}

const latest = { at: null, open: [], series: false };

describe("CPU", () => {
  it("comes from the CPU time used between samples, and from ps's own figure before that", async () => {
    const test = harness();
    test.set([process(10, 1, "/usr/bin/worker", 100, { pcpu: 7 })]);
    await test.system.tick();
    expect((await test.system.view(latest)).nodes.find((node) => node.name === "worker")!.cpu).toBe(7);

    test.advance(SAMPLE_MS, 2000);
    test.set([process(10, 1, "/usr/bin/worker", 102.5, { pcpu: 7 }), process(11, 1, "/usr/bin/fresh", 1, { pcpu: 3 })]);
    await test.system.tick();
    const view = await test.system.view(latest);
    expect(view.nodes.find((node) => node.name === "worker")!.cpu).toBe(50);
    expect(view.nodes.find((node) => node.name === "fresh")!.cpu).toBe(3);
    // 2000 ms busy out of 4 cores × 5000 ms: 0.4 of a core.
    expect(view.machine!.cpu).toBe(0.4);
  });

  it("after a pause falls back to ps's own figure instead of averaging the gap", async () => {
    const test = harness();
    test.set([process(10, 1, "/usr/bin/worker", 100, { pcpu: 9 })]);
    await test.system.tick();
    test.advance(10 * 60_000);
    test.set([process(10, 1, "/usr/bin/worker", 700, { pcpu: 9 })]);
    await test.system.tick();
    expect((await test.system.view(latest)).nodes.find((node) => node.name === "worker")!.cpu).toBe(9);
  });
});

describe("memory", () => {
  it("uses the footprint of the same process and the resident size otherwise", async () => {
    const test = harness();
    test.set([process(10, 1, "/usr/bin/worker", 0), process(11, 1, "/usr/bin/other", 0)]);
    test.setFootprint([
      [10, 3 * MIB],
      [12, 99 * MIB],
    ]);
    await test.system.tick();
    let view = await test.system.view(latest);
    expect(view.nodes.find((node) => node.name === "worker")!.mem).toBe(3 * MIB);
    expect(view.nodes.find((node) => node.name === "other")!.mem).toBe(10 * MIB);
    expect(view.memAt).toBe(test.now());

    // Pid 10 now runs another program: the old footprint is not its.
    test.advance(SAMPLE_MS);
    test.set([process(10, 1, "/usr/bin/reused", 0)]);
    await test.system.tick();
    view = await test.system.view(latest);
    expect(view.nodes.find((node) => node.name === "reused")!.mem).toBe(10 * MIB);
  });

  it("is read often while the card is watched and rarely otherwise", async () => {
    const test = harness();
    await test.system.tick();
    for (let step = 0; step < 12; step++) {
      test.advance(SAMPLE_MS);
      await test.system.tick();
    }
    // Unwatched: the first sample and one a minute later.
    expect(test.asked.filter(Boolean)).toHaveLength(2);

    await test.system.view(latest);
    test.asked.length = 0;
    for (let step = 0; step < 3; step++) {
      test.advance(SAMPLE_MS);
      await test.system.tick();
    }
    expect(test.asked).toEqual([false, false, true]);
    expect((await test.system.view(latest)).footprintMs).toBe(FOOTPRINT_WATCHED_MS);
    expect(FOOTPRINT_IDLE_MS).toBeGreaterThan(FOOTPRINT_WATCHED_MS);
  });
});

describe("the window", () => {
  it("shows a held moment as it was, with a process that has ended since", async () => {
    const test = harness();
    test.set([process(10, 1, "/usr/bin/burst", 0, { pcpu: 90 })]);
    await test.system.tick();
    const then = test.now();
    test.advance(SAMPLE_MS);
    test.set([]);
    await test.system.tick();

    expect((await test.system.view(latest)).nodes.map((node) => node.name)).not.toContain("burst");
    const held = await test.system.view({ at: then, open: [], series: false });
    expect(held.at).toBe(then);
    expect(held.nodes.map((node) => node.name)).toContain("burst");
  });

  it("forgets samples older than ten minutes, and a held moment with them", async () => {
    const test = harness();
    await test.system.tick();
    const first = test.now();
    for (let step = 0; step < WINDOW_MS / SAMPLE_MS + 5; step++) {
      test.advance(SAMPLE_MS);
      await test.system.tick();
    }
    const view = await test.system.view({ at: first, open: [], series: false });
    expect(view.samples.length).toBeLessThanOrEqual(WINDOW_MS / SAMPLE_MS);
    expect(view.samples[0]).toBeGreaterThanOrEqual(test.now() - WINDOW_MS);
    expect(view.at).toBe(test.now());
  });

  it("sends series for busy top rows and for the children of unfolded ones", async () => {
    const test = harness();
    const tree = (time: number) => [
      process(10, 1, "/usr/bin/busy", time, { pcpu: 20 }),
      process(11, 10, "/usr/bin/child", time / 2, { pcpu: 10 }),
      process(12, 1, "/usr/bin/idle", 0),
    ];
    test.set(tree(0));
    await test.system.tick();
    for (const time of [1, 2]) {
      test.advance(SAMPLE_MS);
      test.set(tree(time));
      await test.system.tick();
    }
    const closed = await test.system.view({ at: null, open: [], series: true });
    const busy = closed.nodes.find((node) => node.name === "busy")!;
    expect(closed.samples).toHaveLength(3);
    expect(busy.cpuSeries).toEqual([30, 30, 30]);
    expect(busy.memSeries).toEqual([20, 20, 20]);
    expect(busy.children[0]!.cpuSeries).toBeUndefined();
    expect(closed.nodes.find((node) => node.name === "idle")!.cpuSeries).toBeNull();

    const open = await test.system.view({ at: null, open: ["g:busy"], series: true });
    expect(open.nodes.find((node) => node.name === "busy")!.children[0]!.cpuSeries).toEqual([10, 10, 10]);
    expect(closed.cpu).toHaveLength(3);
  });
});

describe("sampling", () => {
  it("runs only while watched unless the background setting is on", async () => {
    const waits: number[] = [];
    for (const background of [false, true]) {
      const test = harness({ background });
      const stop = new AbortController();
      let rounds = 0;
      await test.system.run(stop.signal, async (ms) => {
        waits.push(ms);
        test.advance(ms);
        if (++rounds === 3) stop.abort();
      });
      expect(test.asked).toHaveLength(background ? 3 : 0);
    }
    expect(waits.every((ms) => ms <= SAMPLE_MS)).toBe(true);
  });

  it("keeps the last sample on screen beside a failure", async () => {
    const test = harness();
    test.set([process(10, 1, "/usr/bin/worker", 0)]);
    await test.system.tick();
    test.advance(SAMPLE_MS * 3);
    test.setFail("host offline");
    const view = await test.system.view(latest);
    expect(view.error).toBe("host offline");
    expect(view.nodes.map((node) => node.name)).toContain("worker");
    expect(test.warnings).toHaveLength(1);
    // The same failure again is not logged again.
    test.advance(SAMPLE_MS);
    await test.system.tick();
    expect(test.warnings).toHaveLength(1);
  });

  it("dates samples by its own clock, so a host whose clock lags keeps its history", async () => {
    const test = harness({ hostSkewMs: -WINDOW_MS * 2 });
    test.set([process(10, 1, "/usr/bin/worker", 0)]);
    await test.system.tick();
    const view = await test.system.view(latest);
    expect(view.at).toBe(test.now());
    expect(view.nodes.map((node) => node.name)).toContain("worker");
  });

  it("answers the first look with a fresh sample", async () => {
    const test = harness();
    const view = await test.system.view(latest);
    expect(test.asked).toHaveLength(1);
    expect(view.at).toBe(test.now());
  });
});

describe("the GPU", () => {
  it("is a share between two reads, and unknown before the second", async () => {
    const test = harness();
    test.set([process(10, 1, "/usr/bin/quest", 0)]);
    test.setGpu({ busy: 90, used: [[10, 1e9]] });
    const first = await test.system.view(latest);
    expect([first.machine!.gpu, first.nodes.find((node) => node.name === "quest")!.gpu]).toEqual([90, null]);
    test.advance(SAMPLE_MS);
    test.setGpu({ busy: 95, used: [[10, 1e9 + SAMPLE_MS * 1e6 * 0.4]] });
    await test.system.tick();
    expect((await test.system.view(latest)).nodes.find((node) => node.name === "quest")!.gpu).toBeCloseTo(40);
    const snapshot = (await test.system.snapshot())!;
    expect([snapshot.hasGpu, snapshot.processes.get(10)!.gpu]).toEqual([true, expect.closeTo(40)]);
  });

  it("is never more in sum than the card is busy, although one process may do two things at once on it", async () => {
    const test = harness();
    test.set([process(10, 1, "/usr/bin/quest", 0), process(11, 1, "/usr/bin/other", 0)]);
    test.setGpu({ busy: 90, used: [[10, 0], [11, 0]] });
    await test.system.view(latest);
    test.advance(SAMPLE_MS);
    test.setGpu({ busy: 90, used: [[10, SAMPLE_MS * 1e6 * 1.5], [11, SAMPLE_MS * 1e6 * 0.3]] });
    await test.system.tick();
    const { processes } = (await test.system.snapshot())!;
    expect([processes.get(10)!.gpu, processes.get(11)!.gpu]).toEqual([expect.closeTo(75), expect.closeTo(15)]);
  });

  it("is in a first snapshot although the last sample was taken unwatched, and per process when asked for", async () => {
    const test = harness();
    test.set([process(10, 1, "/usr/bin/quest", 0)]);
    test.setGpu({ busy: 90, used: [[10, 1e9]] });
    await test.system.tick();
    const plain = (await test.system.snapshot())!;
    expect([plain.machine.gpu, plain.hasGpu]).toEqual([90, false]);
    expect((await test.system.snapshot({ shares: true }))!.hasGpu).toBe(true);
    const asked = test.asked.length;
    await test.system.snapshot({ shares: true });
    expect(test.asked).toHaveLength(asked);
  });

  it("does not wait for a video card the machine does not tell about", async () => {
    const test = harness();
    const snapshot = (await test.system.snapshot({ shares: true }))!;
    expect([snapshot.machine.gpu, snapshot.hasGpu, test.asked.length]).toEqual([null, false, 1]);
  });
});
