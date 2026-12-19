// A stand-in for the engine: the same command line and records that move by themselves, no checks and no deploy.
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const STATE = process.env.SECURITY_WATCH_STATE || join(import.meta.dirname, "..", "state");
const PACE = Number(process.env.FAKE_AUDIT_PACE ?? 2000);

interface Step {
  id: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  log: string | null;
}
interface Fix {
  status: string;
  finishedAt: string | null;
  steps: Step[];
  approval: { decision: string | null; at: string | null };
  commit: object | null;
}

const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
const fileOf = (kind: "runs" | "fixes", id: string) => join(STATE, kind, `${id}.json`);
const readFix = (id: string) => JSON.parse(readFileSync(fileOf("fixes", id), "utf8")) as Fix;

/** A reader never sees half a record. */
function save(file: string, record: object) {
  writeFileSync(`${file}.tmp`, JSON.stringify(record));
  renameSync(`${file}.tmp`, file);
}

/** What the automation runs: a record that fills up, then the plain text with the run's id. */
async function audit() {
  const id = now().replace(/[-:]/g, "");
  const checks = [["server", "Сервер"], ["packages", "Пакеты"], ["code", "Код"], ["infra", "Инфраструктура"]].map(([name, title]) => ({ id: name, title, status: "pending", scope: "", details: [], durationMs: 0 }));
  const target = { id: "shop", name: "acme/shop", path: "/Users/me/work/shop", status: "running", checks };
  const record = { version: 1, id, startedAt: now(), status: "running", targets: [target] };
  for (const check of checks) {
    check.status = "running";
    save(fileOf("runs", id), record);
    await sleep(PACE);
    Object.assign(check, { status: "ok", durationMs: PACE, scope: "понарошку" });
  }
  target.status = "ok";
  const proofLine = "Это заглушка, ничего не проверялось";
  save(fileOf("runs", id), { ...record, finishedAt: now(), status: "ok", verdict: "clean", headline: "Опасного нет.", proof: [{ title: proofLine, status: "ok", note: "" }], proofLine });
  console.log(`Опасного нет.\n\nПрогон ${id}`);
}

async function deploy(id: string) {
  const fix = readFix(id);
  fix.status = "running";
  fix.approval = { ...fix.approval, decision: "approved", at: now() };
  for (const step of fix.steps) {
    if (step.status === "ok") continue;
    Object.assign(step, { status: "running", startedAt: step.startedAt ?? now() });
    if (step.id === "deploy") step.log = `${id}-deploy.log`;
    save(fileOf("fixes", id), fix);
    for (let line = 1; line <= 4; line++) {
      if (step.log !== null) appendFileSync(join(STATE, "logs", step.log), `${step.id}: строка ${line}\n`);
      await sleep(PACE / 4);
    }
    Object.assign(step, { status: "ok", finishedAt: now() });
  }
  save(fileOf("fixes", id), { ...fix, status: "done", finishedAt: now(), commit: { hash: "abc1234", pushed: true, note: "" } });
}

function answer(command: string | undefined, id: string): object {
  switch (command) {
    case "describe": {
      const { targets } = JSON.parse(readFileSync(join(STATE, "config.json"), "utf8")) as { targets: { path: string }[] };
      const folders = targets.slice(0, 1).map(({ path }) => path);
      return { serverCapable: folders, fixable: folders };
    }
    case "approve":
      spawn(process.execPath, [import.meta.filename, "_deploy", id], { detached: true, stdio: "ignore" }).unref();
      return { ok: true };
    case "reject": {
      const fix = readFix(id);
      save(fileOf("fixes", id), { ...fix, status: "rejected", finishedAt: now(), approval: { ...fix.approval, decision: "rejected", at: now() } });
      return { ok: true };
    }
    default:
      throw new Error(`Нет такой команды: ${command}`);
  }
}

const [command, id = ""] = process.argv.slice(2);
if (command === "run") await audit();
else if (command === "_deploy") await deploy(id);
else {
  try {
    console.log(JSON.stringify(answer(command, id)));
  } catch (error) {
    console.log(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
