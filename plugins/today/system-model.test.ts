// Reading `ps`, `top`, `vm_stat` and the rest, naming processes, and folding them into a launch tree.
import { describe, expect, it } from "vitest";
import {
  buildTree,
  cpuSeconds,
  parseArgs,
  parseGpuBusy,
  parseGpuClients,
  parseMeminfo,
  parsePs,
  parseSysctl,
  parseTopMemory,
  parseVmStat,
  processName,
  scriptName,
  type Proc,
  type TreeNode,
} from "./system-model";

describe("cpuSeconds", () => {
  it("reads the macOS and Linux forms", () => {
    expect(cpuSeconds("0:38.72")).toBeCloseTo(38.72);
    expect(cpuSeconds("32:26.60")).toBeCloseTo(1946.6);
    expect(cpuSeconds("01:02:03")).toBe(3723);
    expect(cpuSeconds("2-01:00:00")).toBe(2 * 86_400 + 3600);
    expect(cpuSeconds("1:05,50")).toBeCloseTo(65.5);
    expect(cpuSeconds("soon")).toBeNull();
  });
});

describe("parsePs", () => {
  it("keeps names with spaces and skips what is not a row", () => {
    const rows = parsePs(
      [
        "    1     0   0:38.72   0.1  33776 /sbin/launchd",
        "  700     1   2:00.00  12,5 102400 /Applications/Browser.app/Contents/Frameworks/Browser Helper (Renderer).app/Contents/MacOS/Browser Helper (Renderer)",
        "  801   700   0:00.01   0.0   1024 npm exec acme-mcp@latest --token=xyz",
        "garbage line",
        "",
      ].join("\n"),
    );
    expect(rows).toHaveLength(3);
    expect(rows[1]).toMatchObject({ pid: 700, ppid: 1, cpuTime: 120, pcpu: 12.5, rss: 102_400 * 1024 });
    expect(rows[1]!.comm).toBe("/Applications/Browser.app/Contents/Frameworks/Browser Helper (Renderer).app/Contents/MacOS/Browser Helper (Renderer)");
    expect(rows[2]!.comm).toBe("npm exec acme-mcp@latest --token=xyz");
    expect(rows.every((row) => row.script === null)).toBe(true);
  });
});

it("parseArgs reads command lines by pid", () => {
  expect([...parseArgs("  12 node /srv/app.js --port 3000\n  13 python3 -m worker\n")]).toEqual([
    [12, "node /srv/app.js --port 3000"],
    [13, "python3 -m worker"],
  ]);
});

it("parseTopMemory reads sizes with their units and trend marks", () => {
  const sizes = parseTopMemory("Processes: 3 total\n\nPID    MEM\n92390  1552K\n401    797M+\n12     1.5G-\n7      512B\n");
  expect(sizes.get(92390)).toBe(1552 * 1024);
  expect(sizes.get(401)).toBe(797 * 1024 ** 2);
  expect(sizes.get(12)).toBe(1.5 * 1024 ** 3);
  expect(sizes.get(7)).toBe(512);
});

it("parseVmStat counts memory as Activity Monitor does", () => {
  const text = [
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
    "Pages free:                               1000.",
    "Pages wired down:                          200.",
    "Pages purgeable:                            50.",
    "File-backed pages:                         300.",
    "Anonymous pages:                          1000.",
    "Pages occupied by compressor:              100.",
  ].join("\n");
  const page = 16_384;
  expect(parseVmStat(text)).toEqual({ used: (1000 - 50 + 200 + 100) * page, wired: 200 * page, compressed: 100 * page, cached: (300 + 50) * page });
  expect(parseVmStat("nothing here")).toBeNull();
});

it("parseSysctl reads swap and memory pressure", () => {
  expect(parseSysctl("total = 2048.00M  used = 512.00M  free = 1536.00M  (encrypted)\n2\n")).toEqual({ swapUsed: 512 * 1024 ** 2, pressure: "warn" });
  expect(parseSysctl("total = 0.00M  used = 0.00M  free = 0.00M  (encrypted)\n1\n")).toEqual({ swapUsed: 0, pressure: "normal" });
  expect(parseSysctl("")).toEqual({ swapUsed: null, pressure: null });
});

it("parseMeminfo reads Linux memory", () => {
  const text = "MemTotal: 1000 kB\nMemAvailable: 400 kB\nCached: 100 kB\nBuffers: 20 kB\nSwapTotal: 50 kB\nSwapFree: 30 kB\n";
  expect(parseMeminfo(text)).toEqual({ total: 1000 * 1024, used: 600 * 1024, cached: 120 * 1024, swapUsed: 20 * 1024 });
  expect(parseMeminfo("MemTotal: 1000 kB\n")).toBeNull();
});

describe("scriptName", () => {
  it("names a script by its file, or by its package when the file says little", () => {
    expect(scriptName("node /Users/me/.npm/_npx/abc/node_modules/.bin/acme-mcp")).toBe("acme-mcp");
    expect(scriptName("node /srv/tools/report/dist/index.js --watch")).toBe("report");
    expect(scriptName("python3 -u /Users/me/bin/sync_photos.py")).toBe("sync_photos");
    expect(scriptName("python3 -m http.server 8000")).toBe("http.server");
    expect(scriptName("node --require /srv/setup.cjs --max-old-space-size=4096 /srv/api/main.mjs")).toBe("api");
    expect(scriptName("java -jar /opt/acme/server.jar")).toBe("acme");
    // Relative paths and a flag's separate value never become the name.
    expect(scriptName("node ./index.js")).toBe("index");
    expect(scriptName("node ../tools/server.js")).toBe("tools");
    expect(scriptName("node --max-old-space-size 4096 ./api.js")).toBe("api");
  });

  it("gives nothing for inline code or a name it cannot vouch for", () => {
    expect(scriptName("python3 -c print(1)")).toBeNull();
    expect(scriptName("node -e 1")).toBeNull();
    expect(scriptName("node")).toBeNull();
    expect(scriptName("node /srv/$(whoami).js")).toBeNull();
  });
});

describe("processName", () => {
  it("names an app's helpers after the app", () => {
    expect(processName("/Applications/Browser.app/Contents/Frameworks/Browser Helper (GPU).app/Contents/MacOS/Browser Helper (GPU)", null)).toEqual({ name: "Browser", via: null });
  });
  it("names an interpreter by its script", () => {
    expect(processName("/opt/homebrew/bin/node", "acme-mcp")).toEqual({ name: "acme-mcp", via: "node" });
    expect(processName("/usr/local/Cellar/python/Python.framework/Versions/3.12/Resources/Python.app/Contents/MacOS/Python", "worker")).toEqual({ name: "worker", via: "Python" });
    expect(processName("node", null)).toEqual({ name: "node", via: null });
  });
  it("reads package runners and titles without their flags", () => {
    expect(processName("npm exec @acme/tools-mcp@1.2.3 --token=secret", null)).toEqual({ name: "tools-mcp", via: null });
    expect(processName("postgres: checkpointer --flag", null)).toEqual({ name: "postgres: checkpointer", via: null });
    expect(processName("-zsh", null)).toEqual({ name: "zsh", via: null });
    expect(processName("/usr/sbin/cron", null)).toEqual({ name: "cron", via: null });
  });
});

const proc = (pid: number, ppid: number, name: string, cpu = 0, mem = 0, via: string | null = null): Proc => ({ pid, ppid, name, via, cpu, mem, gpu: 0 });
const find = (nodes: TreeNode[], name: string) => nodes.find((node) => node.name === name)!;

describe("buildTree", () => {
  it("folds helpers, chains of one program and launchers into the row that started them", () => {
    const tree = buildTree([
      proc(0, 0, "kernel_task", 5),
      proc(1, 0, "launchd", 1),
      proc(100, 1, "Editor", 10, 100),
      proc(101, 100, "Editor", 20, 200), // the app's own helper
      proc(102, 101, "Editor", 1, 10), // a chain of the same program
      proc(110, 102, "agent", 30, 300),
      proc(111, 110, "zsh", 1, 5), // a launcher: its children count toward the agent
      proc(112, 111, "acme-mcp", 2, 50, "node"),
      proc(113, 111, "rg", 4, 4),
      proc(114, 111, "rg", 6, 6),
    ]);
    expect(tree.map((node) => node.name).sort()).toEqual(["Editor", "kernel_task", "launchd"]);
    const editor = find(tree, "Editor");
    expect(editor).toMatchObject({ key: "g:Editor", pid: 100, count: 8, cpu: 74, mem: 675 });
    expect(editor.children.map((child) => child.name)).toEqual(["agent"]);
    const agent = editor.children[0]!;
    expect(agent).toMatchObject({ key: "p:110:agent", count: 5, cpu: 43, mem: 365 });
    // Two childless `rg` became one row; the node script kept its interpreter.
    expect(agent.children.map((child) => [child.name, child.via, child.pid, child.count, child.cpu])).toEqual([
      ["acme-mcp", "node", 112, 1, 2],
      ["rg", null, null, 2, 10],
    ]);
    expect(agent.children[1]!.key).toBe("p:110:agent>rg");
  });

  it("keeps equal names under other interpreters apart, and long names short", () => {
    const tree = buildTree([proc(1, 0, "launchd"), proc(10, 1, "Foo"), proc(11, 10, "server", 1, 1, "node"), proc(12, 10, "server", 1, 1, "python3")]);
    expect(find(tree, "Foo").children.map((child) => child.key)).toEqual(["g:Foo>server (node)", "g:Foo>server (python3)"]);
    expect(processName(`/opt/${"x".repeat(500)}`, null).name).toHaveLength(80);
  });

  it("merges top rows of one name and keys them by name", () => {
    const tree = buildTree([proc(1, 0, "launchd"), proc(10, 1, "updater", 1, 10), proc(11, 1, "updater", 2, 20), proc(12, 11, "fetch", 3, 30), proc(13, 1, "cron")]);
    const updater = find(tree, "updater");
    expect(updater).toMatchObject({ key: "g:updater", pid: null, count: 3, cpu: 6, mem: 60 });
    expect(updater.children.map((child) => child.key)).toEqual(["g:updater>fetch"]);
  });

  it("puts an orphan at the top and survives a loop in parents", () => {
    const tree = buildTree([proc(5, 4, "a"), proc(4, 5, "b"), proc(9, 77, "orphan", 1, 1)]);
    expect(tree.map((node) => node.name).sort()).toEqual(["a", "orphan"]);
    expect(find(tree, "a").count).toBe(2);
  });

  it("takes linear time on long input", () => {
    const long = "a".repeat(400_000);
    const started = performance.now();
    parsePs(`1 0 0:01.00 0.0 1 ${long}\n${" ".repeat(400_000)}1`);
    processName(`/${long}`, null);
    processName(`/${"/".repeat(400_000)}`, null);
    processName(`npm exec ${long}`, null);
    scriptName(`node ${"-".repeat(400_000)}`);
    scriptName(`node /${long}/index.js`);
    parseTopMemory(`1 ${"1".repeat(400_000)}`);
    cpuSeconds("1".repeat(400_000));
    parseSysctl(`used = ${"1".repeat(400_000)}`);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("the GPU", () => {
  it("adds up the queues of a process and its clients, and keeps one without work at nothing", () => {
    const text = [
      '  "AppUsage" = ({"API"="Metal","lastSubmittedTime"=5,"accumulatedGPUTime"=100},{"API"="Metal","accumulatedGPUTime"=20})',
      '  "IOUserClientCreator" = "pid 7, quest"',
      '  "AppUsage" = ()',
      '  "IOUserClientCreator" = "pid 8, Editor"',
      '  "AppUsage" = ({"accumulatedGPUTime"=3})',
      '  "IOUserClientCreator" = "pid 7, quest"',
    ].join("\n");
    expect([...parseGpuClients(text)]).toEqual([[7, 123], [8, 0]]);
    expect([parseGpuBusy('"PerformanceStatistics" = {"Device Utilization %"=91,"x"=1}'), parseGpuBusy("")]).toEqual([91, null]);
  });
});
