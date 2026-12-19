// Invented records for tests and pictures: a shop, its packages and its holes do not exist.
// node scripts/fixtures.ts <folder> [--scenario waiting|moving|running|clean] [--runs 30] [--db <automations data.db> --automation <id>]
import { copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const MARK = ".security-watch-fixtures";
export const ENGINE_SCRIPT = "audit.ts";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const SCENARIOS = ["waiting", "moving", "running", "clean"] as const;
export type Scenario = (typeof SCENARIOS)[number];
interface Rest {
  [key: string]: unknown;
}

const iso = (at: number) => new Date(at).toISOString().replace(/\.\d{3}Z$/, "Z");
export const runIdAt = (at: number) => iso(at).replace(/[-:]/g, "");

const check = (id: string, title: string, scope: string, durationMs: number, details: string[]) => ({ id, title, status: "ok", durationMs, scope, findings: 0, details });
const shopChecks = () => [
  check("server", "Сервер", "3 контейнера, 342 пакета", 41_200, ["витрина: 148 пакетов", "база заказов: 121 пакет", "прокси: 73 пакета"]),
  check("packages", "Пакеты", "package-lock.json, 214 пакетов", 6_400, ["Отозванных версий нет"]),
  check("code", "Код", "вся история git, 620 коммитов", 9_100, ["Секретов нет"]),
  check("infra", "Инфраструктура", "2 Dockerfile, compose", 2_900, ["Лишних открытых портов нет"]),
];
const shop = (checks: unknown[] = shopChecks(), status = "ok") => ({ id: "shop", name: "acme/shop", path: "/Users/me/work/shop", status, checks });
const landing = () => ({
  id: "landing", name: "acme/landing", path: "/Users/me/work/landing", status: "ok",
  checks: [check("packages", "Пакеты", "package-lock.json, 58 пакетов", 2_100, []), check("code", "Код", "вся история git, 90 коммитов", 1_800, ["Секретов нет"])],
});
const unfinished = (status: string) => ({ status, durationMs: null, scope: "", details: [] });

const sources = (at: number) => [
  { id: "advisories", title: "База уязвимостей", status: "ok", asOf: iso(at - 5 * HOUR), note: "" },
  { id: "exploited", title: "Что уже используют в атаках", status: "ok", asOf: iso(at - 20 * HOUR), note: "" },
  { id: "malware", title: "Вредоносные пакеты", status: "ok", asOf: iso(at - 2 * HOUR), note: "" },
  { id: "news", title: "Новости: 6 лент", status: "ok", asOf: iso(at - 10 * MINUTE), note: "" },
];
const proof = (at: number) => [
  { title: "Сервер ответил этому прогону", status: "ok", note: `${iso(at + 40_000).slice(11, 19)}, код a1b2` },
  { title: "Пакеты сняты с живого сервера", status: "ok", note: "342 пакета" },
  { title: "Базы свежие", status: "ok", note: "самой старой 20 часов" },
  { title: "Подложенные дыры найдены", status: "ok", note: "6 из 6" },
];
const PROOF_LINE = "342 пакета с сервера, 4 базы, подложенных дыр найдено 6 из 6";

const finding = (at: number, rest: Rest) => ({
  ids: [], target: "shop", check: "packages", where: ["витрина", "package-lock.json"], severity: "high", exploited: false, epss: null, internetFacing: false,
  decision: "message", reason: "", state: "open", isNew: false, firstSeenAt: iso(at - 60 * HOUR), fixId: null, ...rest,
});
const hole = (id: string) => ({ ids: [id], url: `https://example.com/advisories/${id}` });
const auth = (at: number) => finding(at, {
  key: "shop|acme-auth|DEMO-1000", component: "acme-auth", ...hole("DEMO-1000"), installed: "5.2.0", fixed: null, severity: "critical", epss: 0.004,
  title: "Сессия живёт после выхода", reason: "Исправленной версии ещё нет. Вход для сотрудников закрыт снаружи.",
});
const proxy = (at: number) => finding(at, {
  key: "shop|acme-proxy|DEMO-2000", check: "server", component: "acme-proxy", where: ["прокси"], ...hole("DEMO-2000"), installed: "2.7.3", fixed: "2.7.4", severity: "unknown",
  title: "Лишний расход памяти на длинных заголовках", decision: "weekly", reason: "Длина заголовков уже ограничена настройкой.", state: "known", firstSeenAt: iso(at - 300 * HOUR),
});
const upload = (at: number, fixId: string | null, rest: Rest = {}) => finding(at, {
  key: "shop|acme-upload|DEMO-3000", component: "acme-upload", ...hole("DEMO-3000"), installed: "4.2.0", fixed: "4.2.1", epss: 0.11, internetFacing: true,
  title: "Загруженный файл попадает за пределы своей папки", decision: "fix", reason: "Магазин принимает файлы от покупателей. Исправленная версия вышла.", isNew: true, firstSeenAt: iso(at), fixId, ...rest,
});

/** One audit, finished and green unless `rest` says otherwise. */
function run(at: number, rest: Rest = {}) {
  const id = runIdAt(at);
  const record: Rest = {
    version: 1, id, trigger: "schedule", startedAt: iso(at), finishedAt: iso(at + 93_000), status: "ok", verdict: "clean", headline: "Опасного нет.", error: null,
    proof: proof(at), proofLine: PROOF_LINE, targets: [shop(), landing()], sources: sources(at), news: { seen: 21, aboutUs: 0, kept: 0, items: [] },
    findings: [], fixIds: [], messages: [], ...rest,
  };
  return record;
}
const FAILED = { status: "failed", verdict: null, headline: "Проверка упала: сервер", proof: [{ title: "Сервер ответил этому прогону", status: "failed", note: "нет ответа 60 секунд" }], proofLine: "" };

const step = (id: string, group: string, title: string, status: string, from: number | null, seconds: number, note = "", log: string | null = null) => ({
  id, group, title, status, startedAt: from === null ? null : iso(from), finishedAt: from === null || status === "running" || status === "waiting" ? null : iso(from + seconds * 1000), note, log,
});
const STEPS: [id: string, group: string, title: string, seconds: number][] = [
  ["prepare", "fix", "Обновление версии", 12], ["verify", "fix", "Уязвимости больше нет", 9], ["checks", "cicd", "Тесты и линтеры", 48], ["approval", "cicd", "Твоё решение", 240],
  ["deploy", "cicd", "Сборка и выкатка", 312], ["health", "cicd", "Магазин отвечает", 35], ["rescan", "cicd", "Сервер проверен заново", 74], ["commit", "cicd", "Коммит", 3], ["push", "cicd", "Отправка в репозиторий", 6],
];
const LOGGED = ["prepare", "checks", "deploy", "health"];

/** The steps up to `until`, which has `status`; the ones after it have `after`. */
function steps(id: string, at: number, until: string, status: string, after: string, note = "") {
  const last = STEPS.findIndex(([name]) => name === until);
  let clock = at;
  return STEPS.map(([name, group, title, seconds], index) => {
    const started = clock;
    clock += seconds * 1000;
    if (index > last) return step(name, group, title, after, null, 0);
    return step(name, group, title, index === last ? status : "ok", started, seconds, index === last ? note : "", LOGGED.includes(name) ? `${id}-${name}.log` : null);
  });
}

const GATES = ["Исправленная версия известна", "Меняется один пакет", "Версия из той же ветки", "Пакет не в списке вредоносных", "Магазин сейчас отвечает"];
const DIFF = `diff --git a/package-lock.json b/package-lock.json
index aaaaaaa..bbbbbbb 100644
--- a/package-lock.json
+++ b/package-lock.json
@@ -412,9 +412,9 @@
       "license": "MIT"
     },
     "node_modules/acme-upload": {
-      "version": "4.2.0",
-      "resolved": "https://registry.example.com/acme-upload/-/acme-upload-4.2.0.tgz",
-      "integrity": "sha512-demo0000demo0000demo0000demo0000==",
+      "version": "4.2.1",
+      "resolved": "https://registry.example.com/acme-upload/-/acme-upload-4.2.1.tgz",
+      "integrity": "sha512-demo1111demo1111demo1111demo1111==",
       "license": "MIT",
       "engines": {
         "node": ">=20"
`;

function fix(at: number, runId: string, rest: (id: string) => Rest = () => ({})) {
  const id = `fix-${runIdAt(at)}`;
  return {
    version: 1, id, target: "shop", runId, createdAt: iso(at), finishedAt: null, status: "awaiting-approval", mode: "ask",
    title: "acme-upload 4.2.0 → 4.2.1", why: "DEMO-3000, высокая: загруженный файл попадает за пределы своей папки. Магазин принимает файлы от покупателей.",
    findingKeys: ["shop|acme-upload|DEMO-3000"], changes: [{ component: "acme-upload", from: "4.2.0", to: "4.2.1", file: "package-lock.json" }], diff: DIFF,
    gates: GATES.map((title, index) => ({ id: index + 1, title, status: "ok", note: "" })),
    steps: steps(id, at, "approval", "waiting", "pending"), approval: { required: true, decision: null, at: null }, commit: null, ...rest(id),
  };
}

const LOG: Record<string, string> = {
  prepare: "$ npm install acme-upload@4.2.1\nchanged 1 package in 2s\n",
  checks: "$ npm test\n✓ корзина (14)\n✓ заказ (22)\n✓ загрузка файлов (9)\n45 passed\n",
  deploy: `${Array.from({ length: 180 }, (_, n) => `#${n + 1} [build ${(n % 14) + 1}/14] step ${n + 1} done ${(n * 0.7).toFixed(1)}s`).join("\n")}\nshop started\n`,
  health: "GET /health 200 in 41 ms\n",
};

/** The records of a scenario, newest first: what is on top differs, below it is every way a run can end. */
export function records(scenario: Scenario, now: number, count = 30) {
  const fixes: ReturnType<typeof fix>[] = [];
  const top = Math.floor((now - 40 * MINUTE) / (5 * MINUTE)) * 5 * MINUTE;
  const fixed = (at: number, rest: (id: string) => Rest) => {
    const made = fix(at + 99_000, runIdAt(at), rest);
    fixes.push(made);
    return made.id;
  };
  const endings: ((at: number) => Rest)[] = [
    (at) => {
      const moving = scenario === "moving";
      const id = fixed(at, (own) => (moving ? { status: "running", steps: steps(own, now - 330_000, "deploy", "running", "pending"), approval: { required: true, decision: "approved", at: iso(now - 25_000) } } : {}));
      return {
        verdict: "danger", headline: "Готовлю исправление: acme-upload.", fixIds: [id], findings: [auth(at), upload(at, id), proxy(at)],
        messages: [{ at: iso(at + 170_000), text: "В acme-upload опасная уязвимость: магазин принимает файлы от покупателей.\nИсправление готово: 4.2.0 → 4.2.1. Выкатить?", sent: true }],
      };
    },
    (at) => ({ verdict: "notice", headline: "Опасного нет. Новых находок: 1.", findings: [proxy(at)] }),
    () => ({}),
    (at) => {
      const id = fixed(at, (own) => ({
        status: "done", finishedAt: iso(at + 840_000), title: "acme-http 1.9.2 → 1.9.3", why: "DEMO-4000, высокая: ответ одного посетителя попадает в кэш другому.",
        changes: [{ component: "acme-http", from: "1.9.2", to: "1.9.3", file: "package-lock.json" }], steps: steps(own, at + 99_000, "push", "ok", "skipped"),
        approval: { required: true, decision: "approved", at: iso(at + 400_000) }, commit: { hash: "abc1234", pushed: true, note: "Только package-lock.json" },
      }));
      return { verdict: "danger", headline: "Готовлю исправление: acme-http.", fixIds: [id], findings: [upload(at, id, { key: "shop|acme-http|DEMO-4000", component: "acme-http", installed: "1.9.2", fixed: "1.9.3", ...hole("DEMO-4000"), title: "Ответ одного посетителя попадает в кэш другому", reason: "Исправленная версия вышла.", state: "fixed" })] };
    },
    (at) => ({
      ...FAILED, error: { stage: "server", message: "Сервер не ответил за 60 секунд." }, findings: [], sources: sources(at).map((each, n) => (n === 2 ? { ...each, status: "failed", note: "Сайт ответил 503" } : each)),
      targets: [shop(shopChecks().map((each, n) => ({ ...each, ...unfinished(n === 0 ? "failed" : "skipped"), details: n === 0 ? ["Нет ответа за 60 секунд"] : [] })), "failed")],
    }),
    (at) => ({ trigger: "retry", messages: [{ at: iso(at + 95_000), text: "Прошлая проверка не удалась, повтор прошёл.", sent: false }] }),
    () => ({ status: "running", finishedAt: null, verdict: null, headline: "", proof: [], proofLine: "", targets: [shop(shopChecks().map((each, n) => (n === 0 ? each : { ...each, ...unfinished(n === 1 ? "running" : "pending") })), "running")] }),
    (at) => {
      const id = fixed(at, (own) => ({
        status: "rolled-back", mode: "auto", finishedAt: iso(at + 900_000), title: "acme-router 6.0.4 → 6.0.5", why: "DEMO-5000, высокая: двойная косая черта в адресе обходит проверку входа.",
        changes: [{ component: "acme-router", from: "6.0.4", to: "6.0.5", file: "package-lock.json" }], steps: steps(own, at + 99_000, "health", "failed", "skipped", "Магазин не ответил за 3 минуты. Вернул прежнюю версию, он снова отвечает."),
        approval: { required: false, decision: null, at: null },
      }));
      return { verdict: "danger", headline: "Готовлю исправление: acme-router.", fixIds: [id], findings: [upload(at, id, { key: "shop|acme-router|DEMO-5000", component: "acme-router", installed: "6.0.4", fixed: "6.0.5", ...hole("DEMO-5000"), title: "Двойная косая черта в адресе обходит проверку входа", reason: "Адрес открыт всем." })] };
    },
    (at) => ({
      verdict: "danger", headline: "Заражённый пакет на сервере: acme-pay. Сервис остановлен.",
      news: { seen: 34, aboutUs: 2, kept: 1, items: [{ title: "Malicious acme-pay release steals tokens", url: "https://example.com/news/acme-pay", source: "Example News", publishedAt: iso(at - 3 * HOUR), component: "acme-pay", kind: "compromise", why: "На сервере стоит acme-pay 2.3.1, это заражённый выпуск." }] },
      findings: [upload(at, null, { key: "shop|acme-pay|DEMO-6000", component: "acme-pay", installed: "2.3.1", fixed: "2.3.2", ...hole("DEMO-6000"), title: "Вредоносный код в выпуске 2.3.1", severity: "critical", exploited: true, epss: null, decision: "stop", reason: "Пакет заражён. Сервис остановлен, ключи надо сменить." })],
      messages: [{ at: iso(at + 60_000), text: "В acme-pay 2.3.1 вредоносный код. Сервис остановлен. Смени ключи оплаты.", sent: true }],
    }),
  ];
  const runs = Array.from({ length: count }, (_, n) => run(top - n * DAY, scenario === "clean" ? {} : endings[n]?.(top - n * DAY)));
  if (scenario === "running") {
    const done = shopChecks()[0];
    runs.unshift(run(now - 70_000, { status: "running", finishedAt: null, verdict: null, headline: "", proof: proof(now - 70_000).slice(0, 2), proofLine: "", sources: [], news: {}, targets: [shop([done, ...shopChecks().slice(1).map((each, n) => ({ ...each, ...unfinished(n === 0 ? "running" : "pending") }))], "running")] }));
  }
  return { runs, fixes };
}

/** What bb's own list shows for a run: the engine's plain text, with the run's id in its last line. */
export function plainText(record: Rest): { output: string | null; error: string | null } {
  const line = `Прогон ${String(record.id)}`;
  if (record.status === "failed") return { output: null, error: `Script exited with code 1: ${(record.error as { message: string }).message} ${line}` };
  const marks = (record.proof as { title: string; note: string }[]).map(({ title, note }) => `  ✓ ${title}: ${note}`);
  return { output: [String(record.headline), "", "Прогон настоящий", ...marks, "", line].join("\n"), error: null };
}

/** Fills `folder` with `state`, the stand-in engine's repository `shop` and an empty `landing`. Refuses a folder it did not make. */
export function writeFixtures(folder: string, scenario: Scenario, count = 30, now = Date.now()) {
  const root = resolve(folder);
  if (existsSync(root) && readdirSync(root).length > 0 && !existsSync(join(root, MARK))) throw new Error(`${root} is not empty and not a fixture folder.`);
  rmSync(root, { recursive: true, force: true });
  const state = join(root, "state");
  for (const name of ["runs", "fixes", "logs"]) mkdirSync(join(state, name), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, MARK), scenario);
  const { runs, fixes } = records(scenario, now, count);
  for (const each of runs) writeFileSync(join(state, "runs", `${String(each.id)}.json`), JSON.stringify(each, null, 1));
  for (const each of fixes) {
    writeFileSync(join(state, "fixes", `${each.id}.json`), JSON.stringify(each, null, 1));
    for (const { id, log } of each.steps) if (log !== null) writeFileSync(join(state, "logs", log), LOG[id] ?? "");
  }
  const repo = writeEngine(join(root, "shop"));
  mkdirSync(join(root, "landing"));
  const all = ["server", "packages", "code", "infra"];
  writeFileSync(join(state, "config.json"), JSON.stringify({
    version: 1, fixMode: "ask", ownedByEngine: "stays",
    targets: [{ id: "shop", name: "acme/shop", path: repo, checks: all, enabled: true, alsoOwnedByEngine: "stays" }, { id: "landing", name: "acme/landing", path: join(root, "landing"), checks: ["packages", "code"], enabled: true }],
  }, null, 2));
  return { state, repo, runs };
}

/** A repository where the plugin finds an interpreter and a script that plays the engine's part; here both are Node's. */
export function writeEngine(repo: string) {
  mkdirSync(join(repo, ".venv", "bin"), { recursive: true });
  symlinkSync(process.execPath, join(repo, ".venv", "bin", "python3"));
  copyFileSync(join(import.meta.dirname, "fake-audit.ts"), join(repo, ENGINE_SCRIPT));
  return repo;
}

/** Puts the runs into the list of an automation, for pictures: the database belongs to bb's automations plugin. */
async function fillList(file: string, automation: string, runs: Rest[]) {
  const database = realpathSync(file);
  if (database.startsWith(realpathSync(homedir()) + sep)) throw new Error("This can be your own bb. Use a throwaway one, outside the home folder.");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(database);
  const add = db.prepare(`INSERT INTO automation_runs (id, automation_id, run_mode, status, trigger, output, error, exit_code, scheduled_for, started_at, finished_at)
    VALUES (?, ?, 'script', ?, 'schedule', ?, ?, ?, ?, ?, ?)`);
  db.exec("BEGIN");
  db.prepare("DELETE FROM automation_runs WHERE automation_id = ?").run(automation);
  // The oldest row has no record: bb's own text stays there.
  const forgotten = run(Date.parse(String(runs.at(-1)!.startedAt)) - DAY);
  for (const record of [...runs, forgotten]) {
    const started = Date.parse(String(record.startedAt));
    const going = record.status === "running" && record === runs[0];
    const { output, error } = record.status === "running" ? { output: null, error: `Script exited with code 143: Прервано. Прогон ${String(record.id)}` } : plainText(record);
    const status = going ? "running" : error === null ? "succeeded" : "failed";
    add.run(`fixture_${String(record.id)}`, automation, status, going ? null : output, going ? null : error, going ? null : error === null ? 0 : 1, started, started, going ? null : started + 94_000);
  }
  db.exec("COMMIT");
  db.close();
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [folder, ...rest] = process.argv.slice(2);
  const option = (name: string) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
  const scenario = SCENARIOS.find((each) => each === (option("--scenario") ?? "waiting"));
  if (folder === undefined || scenario === undefined) throw new Error(`usage: node scripts/fixtures.ts <folder> [--scenario ${SCENARIOS.join("|")}] [--runs <n>] [--db <file> --automation <id>]`);
  const { state, repo, runs } = writeFixtures(folder, scenario, Number(option("--runs") ?? 30));
  const [db, automation] = [option("--db"), option("--automation")];
  if (db !== undefined && automation !== undefined) await fillList(db, automation, runs);
  console.log(`bb plugin config security-watch set repoPath '${repo}'\nbb plugin config security-watch set engineScript ${ENGINE_SCRIPT}\nbb plugin config security-watch set stateFolder '${state}'`);
}
