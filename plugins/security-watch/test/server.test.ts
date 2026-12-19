import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ENGINE_SCRIPT } from "../scripts/fixtures";
import { folders, put, start } from "./helpers";

const idOf = (state: string, kind: string, at = 0) => readdirSync(join(state, kind)).filter((name) => name.endsWith(".json")).sort().reverse()[at]!.slice(0, -5);

const ids = (state: string) => readdirSync(join(state, "runs")).map((name) => name.slice(0, -5)).sort().reverse();

it("reads nothing and writes nothing before the engine's first run", async () => {
  const { state, repo } = folders(null);
  const { call, harness } = await start(state, repo);
  expect(await call("runs", { ids: ["20300514T071500Z"] })).toEqual({ runs: [], running: null, elsewhere: [] });
  expect(await call("settings_get")).toMatchObject({ stored: false, fixMode: "ask", targets: [{ id: "shop", path: repo, checks: ["server", "packages", "code", "infra"] }] });
  expect(existsSync(state)).toBe(false);
  await harness.lifecycle.dispose();
});

it("is harmless until its settings are filled in, and then says what is wrong with them", async () => {
  const { root, state, repo } = folders(null);
  vi.stubEnv("SECURITY_WATCH_STATE", "");
  const bare = await start("", "");
  expect(await bare.call("runs", { ids: ["20300514T071500Z"] })).toEqual({ runs: [], running: null, elsewhere: [] });
  expect(await bare.call("run_get", { id: "20300514T071500Z" })).toEqual({ run: { status: "missing" }, fixes: [] });
  expect(await bare.call("fix_diff", { id: "fix-1" })).toEqual({ files: [], truncated: false });
  expect(await bare.call("settings_get")).toMatchObject({ ready: false, targets: [], error: null, engineError: null });
  await expect(bare.call("target_add", { path: repo })).rejects.toThrow("папку записей");
  expect(bare.calls).toEqual([]);
  await bare.harness.lifecycle.dispose();

  const lost = await start(state, repo, {}, { engineScript: "tools/none.py" });
  expect(await lost.call("settings_get")).toMatchObject({ ready: true, engineError: expect.stringContaining(join(repo, "tools/none.py")) });
  expect(lost.calls).toEqual([]);
  await lost.harness.lifecycle.dispose();

  // Until the setting names a folder, the engine's own variable does.
  vi.stubEnv("SECURITY_WATCH_STATE", join(root, "from-engine"));
  const same = await start("", repo);
  await same.call("fix_mode_set", { mode: "off" });
  expect(existsSync(join(root, "from-engine", "config.json"))).toBe(true);
  vi.unstubAllEnvs();
  await same.harness.lifecycle.dispose();
});

it("has empty or neutral defaults and keeps the engine's script inside its repository", async () => {
  const { state, repo } = folders(null);
  const { harness } = await start(state, repo);
  const { repoPath, engineScript, stateFolder } = harness.registrations.settingsDescriptors as unknown as Record<string, { default: string; experimental_schema: { safeParse: (value: unknown) => { success: boolean } } }>;
  expect([repoPath!.default, engineScript!.default, stateFolder!.default]).toEqual(["", "audit.py", ""]);
  const takes = (setting: typeof repoPath, value: string) => setting!.experimental_schema.safeParse(value).success;
  expect(["audit.py", "tools/audit.py"].map((value) => takes(engineScript, value))).toEqual([true, true]);
  for (const value of ["", "/bin/sh", "../audit.py", "a/../../b", "./a", "a//b", "a\\b", "a\0b"]) expect(takes(engineScript, value), value).toBe(false);
  for (const setting of [repoPath, stateFolder]) expect(["", "/a", "~/a", "a", "../a"].map((value) => takes(setting, value))).toEqual([true, true, true, false, false]);
  await harness.lifecycle.dispose();
});

it("answers about the runs it is asked for, newest first, each with its fixes", async () => {
  const { state, repo } = folders("waiting");
  const { call, harness } = await start(state, repo);
  const all = ids(state);
  const { runs, running, elsewhere } = await call("runs", { ids: [...all].reverse() });
  expect(runs.map(({ run }: { run: { id: string } }) => run.id)).toEqual(all);
  expect(runs[0]).toMatchObject({ run: { state: "ok", verdict: "danger", proofLine: expect.stringContaining("342") }, fixes: [{ status: "awaiting-approval" }] });
  expect(runs.map(({ run }: { run: { state: string } }) => run.state).slice(0, 8)).toEqual(["ok", "ok", "ok", "ok", "failed", "ok", "interrupted", "ok"]);
  expect([running, elsewhere]).toEqual([null, []]);
  // The list stays light: 400 such rows must travel in one answer.
  expect(JSON.stringify(runs[0].run).length).toBeLessThan(700);
  expect((await call("runs", { ids: [all[2]] })).runs).toHaveLength(1);
  await harness.lifecycle.dispose();
});

it("gives a fix whose audit is not in the list a place, until an hour after its end", async () => {
  const { state, repo } = folders("waiting");
  const { call, harness } = await start(state, repo);
  const [found, ...others] = ids(state);
  const elsewhere = async () => (await call("runs", { ids: others })).elsewhere.map((fix: { status: string }) => fix.status);
  // The fixes that ended long ago stay out; so do those whose audits are in the list.
  expect(await elsewhere()).toEqual(["awaiting-approval"]);
  const id = idOf(state, "fixes");
  const record = JSON.parse(readFileSync(join(state, "fixes", `${id}.json`), "utf8"));
  expect(record.runId).toBe(found);
  const ended = async (status: string, ago: number) => {
    put(state, "fixes", id, { ...record, status, finishedAt: new Date(Date.now() - ago).toISOString() });
    await new Promise((resolve) => setTimeout(resolve, 450));
    return elsewhere();
  };
  expect(await ended("done", 60_000)).toEqual(["done"]);
  expect(await ended("done", 2 * 3_600_000)).toEqual([]);
  await harness.lifecycle.dispose();
});

it("names the run that goes", async () => {
  const { state, repo } = folders("running");
  const { call, harness } = await start(state, repo);
  const [going] = ids(state);
  expect((await call("runs", { ids: [] })).running).toMatchObject({ id: going, state: "running", current: "acme/shop: Пакеты" });
  await harness.lifecycle.dispose();
});

it("has no row for a damaged record, skips names that are not ids, and never follows a link", async () => {
  const { root, state, repo } = folders("clean", 3);
  const good = ids(state);
  put(state, "runs", "20991231T000000Z", "{ not json");
  put(state, "runs", "20991230T000000Z", [1, 2]);
  writeFileSync(join(state, "runs", ".20991229T000000Z.json"), "{}");
  writeFileSync(join(root, "secret.json"), JSON.stringify({ status: "ok", headline: "секрет" }));
  symlinkSync(join(root, "secret.json"), join(state, "runs", "20991227T000000Z.json"));
  const { call, harness } = await start(state, repo);
  const answer = await call("runs", { ids: ["20991231T000000Z", "20991230T000000Z", "20991229T000000Z", "20991227T000000Z", ...good] });
  expect(answer.runs).toHaveLength(3);
  expect(JSON.stringify(answer)).not.toContain("секрет");
  expect((await call("run_get", { id: "20991227T000000Z" })).run.status).toBe("damaged");
  expect((await call("run_get", { id: "20200101T000000Z" })).run).toEqual({ status: "missing" });
  await harness.lifecycle.dispose();
});

it("refuses ids that point outside the folder", async () => {
  const { state, repo } = folders("waiting", 3);
  writeFileSync(join(state, "outside.json"), "{}");
  const { call, calls, harness } = await start(state, repo);
  for (const id of ["../outside", "..", "a/b", "", "x\0", "--help", "-rf"])
    for (const method of ["run_get", "fix_get", "fix_diff", "fix_approve", "fix_reject"]) await expect(call(method, method === "fix_approve" ? { id, updatedAt: 0 } : { id }), `${method} ${id}`).rejects.toThrow();
  await expect(call("runs", { ids: ["../outside"] })).rejects.toThrow();
  expect(calls).toEqual([]);
  await harness.lifecycle.dispose();
});

it("opens a run with its fixes, and a fix without its diff", async () => {
  const { state, repo } = folders("waiting");
  const { call, harness } = await start(state, repo);
  const { run, fixes } = await call("run_get", { id: idOf(state, "runs") });
  expect(run.value.findings.map((finding: { component: string }) => finding.component)).toContain("acme-upload");
  expect(fixes).toHaveLength(1);
  const fix = await call("fix_get", { id: fixes[0].id });
  expect(fix.value).toMatchObject({ hasDiff: true, title: "acme-upload 4.2.0 → 4.2.1" });
  expect(fix.value.diff).toBeUndefined();
  expect((await call("fix_diff", { id: fixes[0].id })).files).toMatchObject([{ path: "package-lock.json" }]);
  await harness.lifecycle.dispose();
});

it("reads only the log a step names, inside the logs folder, and only its tail", async () => {
  const { root, state, repo } = folders("waiting");
  const { call, harness } = await start(state, repo);
  const fixId = idOf(state, "fixes");
  const log = (stepId: string) => call("log_get", { fixId, stepId });
  expect(await log("prepare")).toMatchObject({ found: true, skippedBytes: 0, text: expect.stringContaining("acme-upload") });
  expect(await log("verify")).toMatchObject({ found: false });
  expect(await log("../prepare")).toMatchObject({ found: false });

  const file = join(state, "fixes", `${fixId}.json`);
  const record = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(join(root, "secret.log"), "секрет");
  symlinkSync(join(root, "secret.log"), join(state, "logs", "link.log"));
  writeFileSync(join(state, "logs", "big.log"), `начало${"я".repeat(200_000)}\u001b[31mконец\u001b[0m\r\n`);
  record.steps[0].log = "../../secret.log";
  record.steps[1].log = "link.log";
  record.steps[2].log = "big.log";
  writeFileSync(file, JSON.stringify(record));
  expect(await log("prepare")).toMatchObject({ found: false });
  expect(await log("verify")).toMatchObject({ found: false });
  const big = await log("checks");
  expect(big.text.length).toBeLessThan(140_000);
  expect(big.text.startsWith("я")).toBe(true);
  expect(big.text.endsWith("яконец\n")).toBe(true);
  expect(big.skippedBytes).toBeGreaterThan(100_000);
  await harness.lifecycle.dispose();
});

it("calls the engine with an argument list and its folder of records, without bb's own variables", async () => {
  const { state, repo } = folders("waiting", 3);
  mkdirSync(join(repo, "tools"));
  writeFileSync(join(repo, "tools/audit.py"), "");
  vi.stubEnv("BB_THREAD_TOKEN", "secret");
  const { call, calls, harness } = await start(state, repo, {}, { engineScript: "tools/audit.py" });
  const id = idOf(state, "fixes");
  expect(await call("fix_reject", { id })).toEqual({ ok: true });
  expect(calls[0]).toMatchObject({ command: join(repo, ".venv/bin/python3"), args: [join(repo, "tools/audit.py"), "reject", id], cwd: repo });
  expect(calls[0]!.env.SECURITY_WATCH_STATE).toBe(state);
  expect(Object.keys(calls[0]!.env).filter((key) => key.startsWith("BB_"))).toEqual([]);
  vi.unstubAllEnvs();
  await harness.lifecycle.dispose();
});

it("shows the engine's own words when it refuses, and says when it is not there", async () => {
  const { state, repo } = folders("waiting", 3);
  const id = idOf(state, "fixes");
  const refused = Object.assign(new Error("exit 1"), { stdout: '{"error": "Исправление уже выкатывается."}', code: 1 });
  const refuses = async (repoPath: string, replies: Record<string, unknown>, words: string) => {
    const { call, harness } = await start(state, repoPath, replies);
    await expect(call("fix_reject", { id })).rejects.toThrow(words);
    await harness.lifecycle.dispose();
  };
  await refuses(repo, { reject: refused }, "Исправление уже выкатывается.");
  await refuses(repo, { reject: "Traceback…" }, "не так");
  await refuses("", {}, "не настроен");
  rmSync(join(repo, ENGINE_SCRIPT));
  await refuses(repo, {}, "не найден файл");
});

it("sends a decision once, only for a fix that waits, and only for the version that was seen", async () => {
  const { state, repo } = folders("waiting");
  const { call, calls, harness } = await start(state, repo);
  const waiting = idOf(state, "fixes");
  const done = idOf(state, "fixes", 1);
  const seen = async (id: string) => (await call("fix_get", { id })).value.updatedAt as number;
  await expect(call("fix_approve", { id: done, updatedAt: await seen(done) })).rejects.toThrow("уже не ждёт");
  const updatedAt = await seen(waiting);
  await expect(call("fix_approve", { id: waiting, updatedAt: updatedAt - 1 })).rejects.toThrow("измениться");
  const yes = () => call("fix_approve", { id: waiting, updatedAt });
  const both = await Promise.allSettled([yes(), yes()]);
  expect(both.map((each) => each.status).sort()).toEqual(["fulfilled", "rejected"]);
  // The engine said yes, but its record still says «waiting»: nothing more goes out.
  await expect(yes()).rejects.toThrow("уже отправлено");
  await expect(call("fix_reject", { id: waiting })).rejects.toThrow("уже отправлено");
  expect(calls.map(({ args }) => args.slice(1))).toEqual([["approve", waiting]]);
  await harness.lifecycle.dispose();
});

it("takes another try after the engine refused, but not after a decision is on record", async () => {
  const { state, repo } = folders("waiting");
  const { call, calls, harness } = await start(state, repo, { reject: { error: "нет" }, approve: Object.assign(new Error("gone"), { code: "ENOENT" }) });
  const id = idOf(state, "fixes");
  await expect(call("fix_reject", { id })).rejects.toThrow("нет");
  const updatedAt = (await call("fix_get", { id })).value.updatedAt;
  await expect(call("fix_approve", { id, updatedAt })).rejects.toThrow("не запустился");
  expect(calls).toHaveLength(2);
  const record = JSON.parse(readFileSync(join(state, "fixes", `${id}.json`), "utf8"));
  put(state, "fixes", id, { ...record, approval: { required: true, decision: "approved", at: null } });
  await expect(call("fix_reject", { id })).rejects.toThrow("уже принято");
  expect(calls).toHaveLength(2);
  await harness.lifecycle.dispose();
});

it("does not send a decision again when the engine died or hung without an answer: it can be at work", async () => {
  for (const failure of [{ killed: true }, { code: 1 }]) {
    const { state, repo } = folders("waiting");
    const { call, calls, harness } = await start(state, repo, { approve: Object.assign(new Error("gone"), failure) });
    const id = idOf(state, "fixes");
    const updatedAt = (await call("fix_get", { id })).value.updatedAt;
    await expect(call("fix_approve", { id, updatedAt })).rejects.toThrow("Движок");
    await expect(call("fix_approve", { id, updatedAt })).rejects.toThrow("уже отправлено");
    expect(calls).toHaveLength(1);
    await harness.lifecycle.dispose();
  }
});

it("gives up on a folder it cannot read and recovers with it", async () => {
  const { state, repo } = folders("clean", 3);
  const { call, harness } = await start(state, repo);
  const asked = { ids: ids(state) };
  chmodSync(join(state, "runs"), 0o000);
  try {
    expect((await call("runs", asked)).runs).toEqual([]);
  } finally {
    chmodSync(join(state, "runs"), 0o700);
  }
  await new Promise((resolve) => setTimeout(resolve, 450));
  expect((await call("runs", asked)).runs).toHaveLength(3);
  await harness.lifecycle.dispose();
});

it("reads a file again after the system refused it once", async () => {
  const { state, repo } = folders("clean", 3);
  const { call, harness } = await start(state, repo);
  const asked = { ids: ids(state) };
  const file = join(state, "runs", `${asked.ids[0]}.json`);
  chmodSync(file, 0o000);
  expect((await call("runs", asked)).runs).toHaveLength(2);
  chmodSync(file, 0o600);
  await new Promise((resolve) => setTimeout(resolve, 450));
  expect((await call("runs", asked)).runs).toHaveLength(3);
  await harness.lifecycle.dispose();
});

it("cuts a diff that has no line ends", async () => {
  const { state, repo } = folders("waiting");
  const { call, harness } = await start(state, repo);
  const id = idOf(state, "fixes");
  put(state, "fixes", id, { id, status: "done", diff: "x".repeat(600 * 1024) });
  const { files, truncated } = await call("fix_diff", { id });
  expect(truncated).toBe(true);
  expect(files[0].patch.length).toBe(512 * 1024);
  await harness.lifecycle.dispose();
});

it("does not name a fix mode it does not know", async () => {
  const { state, repo } = folders("waiting", 3);
  const { call, harness } = await start(state, repo);
  const file = join(state, "config.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), fixMode: "weekly" }));
  expect((await call("settings_get")).fixMode).toBeNull();
  await harness.lifecycle.dispose();
});

it("edits config.json one thing at a time and keeps the keys it does not know", async () => {
  const { root, state, repo } = folders("waiting", 3);
  const { call, harness } = await start(state, repo, { describe: { serverCapable: [repo], fixable: [repo] } });
  const file = join(state, "config.json");
  const stored = () => JSON.parse(readFileSync(file, "utf8"));
  const other = join(root, "Мой Repo 1");
  mkdirSync(other);

  await Promise.all([call("fix_mode_set", { mode: "off" }), call("target_add", { path: other }), call("target_update", { id: "landing", enabled: false })]);
  expect(stored()).toMatchObject({ fixMode: "off", ownedByEngine: "stays" });
  expect(stored().targets).toMatchObject([
    { id: "shop", alsoOwnedByEngine: "stays" },
    { id: "landing", enabled: false },
    { id: "repo-1", name: "Мой Repo 1", path: other, checks: ["packages", "code", "infra"], enabled: true },
  ]);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readdirSync(state).filter((name) => name.includes("tmp"))).toEqual([]);

  // The engine's own keys stay on the disk, not on the screen.
  expect(JSON.stringify(await call("settings_get"))).not.toContain("wnedByEngine");

  const raw = stored();
  raw.targets[0].checks = ["packages", "dast"];
  writeFileSync(file, JSON.stringify(raw));
  await call("target_update", { id: "shop", checks: ["infra", "code"] });
  expect(stored().targets[0]).toMatchObject({ checks: ["code", "infra", "dast"], alsoOwnedByEngine: "stays" });
  await call("target_remove", { id: "landing" });
  expect(stored().targets.map((target: { id: string }) => target.id)).toEqual(["shop", "repo-1"]);
  await harness.lifecycle.dispose();
});

it("refuses a folder that is not there, not a folder, too wide, or already listed", async () => {
  const { root, state, repo } = folders("waiting", 3);
  const { call, harness } = await start(state, repo, { describe: { serverCapable: [], fixable: [] } });
  writeFileSync(join(root, "file"), "");
  mkdirSync(join(root, "one"));
  symlinkSync(join(root, "one"), join(root, "same"));
  const add = (path: string) => call("target_add", { path });
  await expect(add(join(root, "none"))).rejects.toThrow("нет");
  await expect(add(join(root, "file"))).rejects.toThrow("файл");
  await expect(add("relative/path")).rejects.toThrow("полный путь");
  await expect(add("/")).rejects.toThrow("большая");
  await expect(add(homedir())).rejects.toThrow("большая");
  await add(join(root, "one"));
  await expect(add(join(root, "same"))).rejects.toThrow("уже в списке");
  await expect(call("target_update", { id: "one", checks: [] })).rejects.toThrow("хотя бы одну");
  await expect(call("target_update", { id: "one", checks: ["server"] })).rejects.toThrow("нет сервера");
  await expect(call("target_remove", { id: "nobody" })).rejects.toThrow("уже нет");
  await harness.lifecycle.dispose();
});

it("never writes over a config it cannot read", async () => {
  const { state, repo } = folders("waiting", 3);
  const { call, harness } = await start(state, repo);
  for (const broken of ["{ half", '"text"', '{"targets": 5}']) {
    writeFileSync(join(state, "config.json"), broken);
    expect((await call("settings_get")).error).toContain("config.json");
    await expect(call("fix_mode_set", { mode: "auto" })).rejects.toThrow("config.json");
    expect(readFileSync(join(state, "config.json"), "utf8")).toBe(broken);
  }
  // A link is not followed, and no edit puts a plain file in its place.
  rmSync(join(state, "config.json"));
  writeFileSync(join(state, "elsewhere.json"), "{}");
  symlinkSync(join(state, "elsewhere.json"), join(state, "config.json"));
  await expect(call("fix_mode_set", { mode: "auto" })).rejects.toThrow("не обычный файл");
  expect(readFileSync(join(state, "elsewhere.json"), "utf8")).toBe("{}");
  await harness.lifecycle.dispose();
});

it("creates a private state folder with the first edit", async () => {
  const { state, repo } = folders(null);
  const { call, harness } = await start(state, repo, { describe: { serverCapable: [repo], fixable: [repo] } });
  expect(await call("fix_mode_set", { mode: "off" })).toMatchObject({ stored: true, fixMode: "off", targets: [{ id: "shop", serverCapable: true, fixable: true }] });
  expect(statSync(state).mode & 0o777).toBe(0o700);
  await harness.lifecycle.dispose();
});

it("offers the folders of bb's projects on this machine that are not listed", async () => {
  const { state, repo } = folders("waiting", 3);
  const { call, harness } = await start(state, repo);
  expect(await call("suggestions")).toEqual({ folders: [] });
  await call("target_remove", { id: "shop" });
  expect(await call("suggestions")).toEqual({ folders: [{ name: "Shop", path: repo }] });
  await harness.lifecycle.dispose();
});

it("refreshes the list within two seconds of a change, and stops with the plugin", async () => {
  const { state, repo } = folders("clean", 3);
  const { harness } = await start(state, repo);
  const service = harness.behavior.runService("records");
  const tags = () => harness.inspection.experimental_rpcInvalidations.flatMap((each) => each ?? []);
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(tags()).toEqual([]);

  put(state, "runs", "20991231T000000Z", { status: "running", startedAt: new Date().toISOString() });
  await vi.waitFor(() => expect(tags()).toEqual(expect.arrayContaining(["runs", "run:20991231T000000Z"])), { timeout: 2000 });

  const before = tags().length;
  writeFileSync(join(state, "config.json"), "{}");
  await vi.waitFor(() => expect(tags().slice(before)).toContain("config"), { timeout: 2000 });

  service.controller.abort();
  await service.done;
  const after = tags().length;
  put(state, "runs", "20991230T000000Z", {});
  await new Promise((resolve) => setTimeout(resolve, 1200));
  expect(tags()).toHaveLength(after);
  await harness.lifecycle.dispose();
});

it("follows the log of a step that runs", async () => {
  const { state, repo } = folders("waiting", 3);
  const { harness } = await start(state, repo);
  const id = idOf(state, "fixes");
  const file = join(state, "fixes", `${id}.json`);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), status: "running" }));
  const service = harness.behavior.runService("records");
  await new Promise((resolve) => setTimeout(resolve, 300));
  writeFileSync(join(state, "logs", `${id}-checks.log`), "ещё строка");
  await vi.waitFor(() => expect(harness.inspection.experimental_rpcInvalidations.flat()).toContain(`log:${id}`), { timeout: 2000 });
  service.controller.abort();
  await service.done;
  await harness.lifecycle.dispose();
});

it("reads 400 runs fast the second time", async () => {
  const { state, repo } = folders("waiting", 400);
  const { call, harness } = await start(state, repo);
  const asked = { ids: ids(state) };
  await call("runs", asked);
  await new Promise((resolve) => setTimeout(resolve, 450));
  const started = performance.now();
  expect((await call("runs", asked)).runs).toHaveLength(400);
  expect(performance.now() - started).toBeLessThan(500);
  await harness.lifecycle.dispose();
});
