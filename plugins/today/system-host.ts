// «Система» on the machine: one sample of the processes and of memory; only names and numbers leave it.
import {
  INTERPRETER,
  parseArgs,
  parseGpuBusy,
  parseGpuClients,
  parseMeminfo,
  parsePs,
  parseSysctl,
  parseTopMemory,
  parseVmStat,
  scriptName,
  type Gpu,
  type Machine,
  type Sample,
} from "./system-model";

export interface SystemHostDeps {
  platform: NodeJS.Platform;
  run: (argv: string[], options?: { timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr: string }>;
  cpus: () => { times: { user: number; nice: number; sys: number; idle: number; irq: number } }[];
  totalmem: () => number;
  readFile: (path: string) => Promise<string>;
  now: () => number;
}

const TIMEOUT_MS = 10_000;
/** `ps -p` takes a list; a long one goes in parts. */
const PIDS_PER_CALL = 200;

/** macOS tools by full path: another `ps` earlier in PATH would print other columns. */
const DARWIN_TOOLS: Record<string, string> = { ps: "/bin/ps", top: "/usr/bin/top", vm_stat: "/usr/bin/vm_stat", sysctl: "/usr/sbin/sysctl", ioreg: "/usr/sbin/ioreg" };

export function createSystemHost(deps: SystemHostDeps) {
  // An interpreter's script does not change while it runs: its command line is read once.
  const scripts = new Map<string, string | null>();
  const id = (process: { pid: number; comm: string }) => `${process.pid}:${process.comm}`;
  const tool = (name: string) => (deps.platform === "darwin" ? (DARWIN_TOOLS[name] ?? name) : name);

  async function machine(): Promise<Machine> {
    const cpus = deps.cpus();
    let cpuBusy = 0;
    let cpuAll = 0;
    for (const { times } of cpus) {
      const busy = times.user + times.nice + times.sys + times.irq;
      cpuBusy += busy;
      cpuAll += busy + times.idle;
    }
    const base = { cores: Math.max(1, cpus.length), cpuBusy, cpuAll, memTotal: deps.totalmem() };
    if (deps.platform === "darwin") {
      const [vm, sysctl] = await Promise.all([
        deps.run([tool("vm_stat")], { timeoutMs: TIMEOUT_MS }),
        deps.run([tool("sysctl"), "-n", "vm.swapusage", "kern.memorystatus_vm_pressure_level"], { timeoutMs: TIMEOUT_MS }),
      ]);
      const memory = vm.code === 0 ? parseVmStat(vm.stdout) : null;
      const { swapUsed, pressure } = sysctl.code === 0 ? parseSysctl(sysctl.stdout) : { swapUsed: null, pressure: null };
      return {
        ...base,
        memUsed: memory?.used ?? 0,
        memWired: memory?.wired ?? null,
        memCompressed: memory?.compressed ?? null,
        memCached: memory?.cached ?? null,
        swapUsed,
        pressure,
      };
    }
    const info = deps.platform === "linux" ? parseMeminfo(await deps.readFile("/proc/meminfo").catch(() => "")) : null;
    return {
      ...base,
      memTotal: info?.total ?? base.memTotal,
      memUsed: info?.used ?? 0,
      memWired: null,
      memCompressed: null,
      memCached: info?.cached ?? null,
      swapUsed: info?.swapUsed ?? null,
      pressure: null,
    };
  }

  async function footprint(): Promise<[number, number][] | null> {
    // Only macOS `top` reports the footprint; elsewhere the resident size stands in.
    if (deps.platform !== "darwin") return null;
    const top = await deps.run([tool("top"), "-l", "1", "-s", "0", "-n", "5000", "-stats", "pid,mem"], { timeoutMs: TIMEOUT_MS });
    return top.code === 0 ? [...parseTopMemory(top.stdout)] : null;
  }

  async function gpu(): Promise<Gpu | null> {
    // Apple's own GPU tells its time by process; other machines have no such source without an administrator.
    if (deps.platform !== "darwin") return null;
    const [clients, device] = await Promise.all([
      deps.run([tool("ioreg"), "-w", "0", "-r", "-c", "AGXDeviceUserClient", "-l"], { timeoutMs: TIMEOUT_MS }),
      deps.run([tool("ioreg"), "-w", "0", "-r", "-d", "1", "-c", "IOAccelerator"], { timeoutMs: TIMEOUT_MS }),
    ]);
    const used = clients.code === 0 ? parseGpuClients(clients.stdout) : new Map<number, number>();
    return used.size === 0 ? null : { busy: device.code === 0 ? parseGpuBusy(device.stdout) : null, used: [...used] };
  }

  return {
    async sample({ footprint: withFootprint, gpu: withGpu }: { footprint: boolean; gpu: boolean }): Promise<Sample> {
      const at = deps.now();
      const [ps, memory, sizes, graphics] = await Promise.all([
        deps.run([tool("ps"), "-A", "-o", "pid=,ppid=,time=,%cpu=,rss=,comm="], { timeoutMs: TIMEOUT_MS }),
        machine(),
        withFootprint ? footprint() : Promise.resolve(null),
        withGpu ? gpu() : Promise.resolve(null),
      ]);
      if (ps.code !== 0) throw new Error(`ps не ответил: ${ps.stderr.trim().slice(0, 200) || `код ${ps.code}`}`);
      const processes = parsePs(ps.stdout);

      const live = new Set(processes.map(id));
      for (const key of scripts.keys()) if (!live.has(key)) scripts.delete(key);
      const unread = processes.filter((process) => {
        const base = process.comm.slice(process.comm.lastIndexOf("/") + 1);
        return INTERPRETER.test(base) && !scripts.has(id(process));
      });
      for (let start = 0; start < unread.length; start += PIDS_PER_CALL) {
        const part = unread.slice(start, start + PIDS_PER_CALL);
        const args = await deps.run([tool("ps"), "-ww", "-o", "pid=,args=", "-p", part.map((process) => process.pid).join(",")], { timeoutMs: TIMEOUT_MS });
        // `ps -p` exits non-zero when one of the pids is gone; the rest of its output still holds.
        const lines = parseArgs(args.stdout);
        for (const process of part) {
          const line = lines.get(process.pid);
          if (line !== undefined) scripts.set(id(process), scriptName(line));
        }
      }
      return {
        at,
        processes: processes.map((process) => ({ ...process, script: scripts.get(id(process)) ?? null })),
        footprint: sizes,
        gpu: graphics,
        machine: memory,
      };
    },
  };
}
