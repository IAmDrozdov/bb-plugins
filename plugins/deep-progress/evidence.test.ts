import { expect, test, vi } from "vitest";
import { checkResults, evidenceReader, openForm, summary } from "./evidence";
import { confidence, dependencies, matchRequest, points, related } from "./assessment";
import { requestLog, type Request } from "./requests";
import { readOnly } from "./shell";
import { base, describe, type Event, type Info, type Threads } from "./progress";
import type { Entry } from "./schema";
import { stringsFor } from "./strings";
import { checkName } from "./view";

function command(command: string, exitCode?: number, aggregatedOutput = "private log\n8 tests passed", status = "completed") {
  return {
    type: "commandExecution" as const,
    command,
    exitCode,
    status: status as "completed",
    cwd: "/Users/me",
    id: "cmd",
    approvalStatus: null,
    aggregatedOutput,
  };
}
function event(seq: number, item: object, type = "item/completed", turnId = "a") {
  return { type, seq, scope: { kind: "turn", turnId }, createdAt: 1000 * seq, data: { item } } as Event;
}
const file = (path = "/Users/me/private/format.ts", extra: object = {}) => ({
  type: "fileChange",
  status: "completed",
  changes: [{ path, kind: "update", diff: "private diff" }],
  ...extra,
});
const focus = {
  id: "main",
  title: "Task",
  archivedAt: null,
  status: "active",
  statusChangedAt: 100,
  runtime: { displayStatus: "active" },
  activity: { activeBackgroundAgentCount: 0, activeBackgroundCommandCount: 0, activeWorkflowCount: 0 },
} as Info;
const en = stringsFor("en");
const row = { ...base(focus), state: "working" as const };
const one = (cmd: string, code?: number, output?: string, status?: string) => checkResults(command(cmd, code, output, status));

test("a check needs an attributable exit status, and a count needs a test summary", () => {
  expect(one("uv run pytest -q", 0)).toMatchObject([{ name: "pytest", result: "ok", basis: "exit", passed: 8 }]);
  expect(one("npm test", 2)).toMatchObject([{ code: 2, result: "failed", basis: "exit", passed: null }]);
  expect(one("npm test", undefined, "")).toMatchObject([{ result: "ok", basis: "exit", code: null }]);
  expect(one("npm test", 0, "8 passed\n1 failed")[0]).toMatchObject({ passed: null });
  expect(one("npm test", 0)[0]).toMatchObject({ name: "npm test", label: "tests" });
  expect(one("npm run build", 0)[0]).toMatchObject({ name: "npm run build", label: "build", passed: null });
  const names = (language: string) =>
    ["npm run lint", "npx tsc", "cargo clippy", "cargo build", "./scripts/check.sh", "pytest"].map((cmd) => checkName(one(cmd, 0)[0], stringsFor(language)));
  expect(names("en")).toEqual(["Linter · npm run lint", "Type check · tsc", "Linter · cargo clippy", "Build · cargo build", "Script · check.sh", "pytest"]);
  expect(names("ru")).toEqual(["Линтер · npm run lint", "Проверка типов · tsc", "Линтер · cargo clippy", "Сборка · cargo build", "Скрипт · check.sh", "pytest"]);
  // Claude Code: a failed command carries code 1 and the real code in its output.
  expect(one("npm test", 1, "Exit code 3\nboom", "failed")).toMatchObject([{ result: "failed", code: 3 }]);
  for (const cmd of ["echo npm test", "npm test --help", "vitest\n$(true)", "npm test && ", "npm run lint -- --fix"])
    expect(one(cmd, 0)).toEqual([]);
});

test("real runs are recognized through wrappers, prefixes and pipelines", () => {
  for (const cmd of [
    "cd web && npm test",
    "CI=1 npm test",
    "/bin/zsh -lc 'cd web && npm test'",
    "bash -c \"npx vitest run\"",
    "scripts/test.sh deep-progress",
    "./scripts/check.sh",
    "make test",
    "python -m pytest",
  ])
    expect(one(cmd, 0)[0]).toMatchObject({ result: "ok", basis: "exit", piped: false });
  // The exit status of a pipeline is the status of `tail`, so only the summary can speak.
  expect(one("npm test 2>&1 | tail -20", 0, "noise")).toMatchObject([{ result: "unknown", basis: "none", piped: true }]);
  expect(one("npm test 2>&1 | tail -20", 0, " Tests  21 passed (21)")).toMatchObject([
    { result: "ok", basis: "output", passed: 21, piped: true },
  ]);
  expect(one("npm test | tail", 0, " Tests  1 failed | 20 passed (21)")).toMatchObject([
    { result: "failed", basis: "output", failed: 1 },
  ]);
  expect(one("npm test || true", 0, "")).toMatchObject([{ result: "unknown" }]);
  expect(one("npm test; echo done", 0, "")).toMatchObject([{ result: "unknown" }]);
  expect(one("npm run build && npm test", 0, "")).toHaveLength(2);
  expect(one("npm run build && npm test", 1, "", "failed")).toMatchObject([{ result: "unknown" }, { result: "unknown" }]);
});

test("runs that test nothing are not checks, and filtered runs are marked", () => {
  for (const cmd of ["pytest --co", "pytest --collect-only -q", "tsc --showConfig", "tsc --init", "go test -run NONE ./...", "vitest list", "jest --listTests", "cargo test --no-run"])
    expect(one(cmd, 0)).toEqual([]);
  for (const cmd of ["vitest run parser", "pytest -k parse", "go test -run TestParse ./...", "npm test -- parser", "pytest tests/test_a.py"])
    expect(one(cmd, 0)[0]).toMatchObject({ part: true });
  expect(one("go test ./...", 0, "ok  \tacme/mono\t0.1s")[0]).toMatchObject({ part: false, result: "ok" });
});

test("summaries of common runners give numbers only, in linear time", () => {
  expect(summary("=== 1 failed, 7 passed in 0.2s ===")).toEqual({ passed: 7, failed: 1, ok: true });
  expect(summary("test result: ok. 8 passed; 0 failed; 0 ignored")).toEqual({ passed: 8, failed: 0, ok: true });
  expect(summary("# pass 5\n# fail 0")).toEqual({ passed: 5, failed: 0, ok: true });
  expect(summary("  3 passing (20ms)\n  1 failing")).toEqual({ passed: 3, failed: 1, ok: true });
  expect(summary("Found 2 errors in 1 file.")).toEqual({ passed: null, failed: 2, ok: false });
  expect(summary("nothing here")).toBeNull();
  const begin = performance.now();
  summary("=".repeat(400_000));
  summary("1 ".repeat(200_000));
  expect(performance.now() - begin).toBeLessThan(300);
});

test("commands that only read or commit leave a check alone; others and edits at any depth do not", () => {
  for (const cmd of ["git status && git diff", "cat a.ts | head -5", "rg foo src", "git -C /Users/me/acme log -1", "git add -A && git commit -m x", "bb thread tell thr_a 'done'"])
    expect(readOnly(cmd)).toBe(true);
  for (const cmd of ["sed -i '' s/a/b/ x.ts", "git checkout -- x.ts", "echo x > a.ts", "node build.js", "find . -delete", "npm install"])
    expect(readOnly(cmd)).toBe(false);
});

function api(events: { items?: Event[]; requests?: Event[]; messages?: Record<number, object> }) {
  const calls: { types: string[]; order?: string; afterSeq?: number }[] = [];
  const threads = {
    get: async () => ({ parentThreadId: "dad" }),
    events: {
      list: vi.fn(async (args: { types: string[]; order?: string; afterSeq?: number; beforeSeq?: number; limit?: number }) => {
        calls.push(args);
        if (args.types.includes("item/completed"))
          return (events.items ?? [])
            .filter((e) => e.seq > (args.afterSeq ?? 0))
            .sort((a, b) => (args.order === "asc" ? a.seq - b.seq : b.seq - a.seq))
            .slice(0, args.limit ?? 100);
        const list = (events.requests ?? []).filter((e) => args.types.includes(e.type) && e.seq > (args.afterSeq ?? 0) && e.seq < (args.beforeSeq ?? Infinity));
        return list.sort((a, b) => (args.order === "asc" ? a.seq - b.seq : b.seq - a.seq)).slice(0, args.limit ?? 100);
      }),
    },
    message: vi.fn(async ({ seq, after }: { seq: number; after?: number }) => {
      const message = events.messages?.[seq];
      if (!message) throw Error("message_not_found");
      return { message, before: [], after: after ? [] : [] };
    }),
  };
  return { threads: threads as unknown as Threads, calls, raw: threads };
}
const requested = (seq: number, initiator: string, kind?: string, senderThreadId: string | null = null) =>
  ({ seq, type: "client/turn/requested", scope: { kind: "thread" }, createdAt: seq * 1000, data: { requestId: "q" + seq, initiator, senderThreadId, systemMessageKind: kind } }) as unknown as Event;
const accepted = (seq: number, request: number, turnId: string) =>
  ({ seq, type: "turn/input/accepted", scope: { kind: "turn", turnId }, createdAt: seq * 1000, data: { clientRequestId: "q" + request } }) as unknown as Event;
const user = (seq: number, text: string, initiator = "user") => ({
  messageSeq: seq,
  role: "user",
  initiator,
  text,
  createdAt: seq * 1000,
  turnRequest: { status: "accepted" },
});

test("the latest clarification survives any number of child reports after it", async () => {
  const requests = [requested(1, "user"), accepted(2, 1, "t1"), requested(10, "user"), accepted(11, 10, "t2")];
  for (let i = 0; i < 8; i++) requests.push(requested(20 + 2 * i, "system", "child-completed"), accepted(21 + 2 * i, 20 + 2 * i, "n" + i));
  const { threads } = api({
    requests,
    messages: { 1: user(1, "Импорт рецептов\n- Найти таблицы\n- Не трогать файл config.ts"), 10: user(10, "Дроби оставь как есть") },
    items: [event(40, { type: "agentMessage", text: "Принял отчёт." }, "item/completed", "n7")],
  });
  const read = evidenceReader(requestLog());
  const result = await read(threads, "main", false, new AbortController().signal);
  expect(result.initial).toMatchObject({ seq: 1, by: "user", cut: false });
  expect(result.requests.map((r) => r.seq)).toEqual([10]);
  expect(result.incomplete).toBe(false);
  expect(result.reply).toMatchObject({ seq: 40, after: "notice", notice: "child" });
});

test("a parent's new task counts as a clarification; a long request says it was cut", async () => {
  const { threads } = api({
    requests: [requested(1, "agent", undefined, "dad"), accepted(2, 1, "t1"), requested(5, "agent", undefined, "dad"), accepted(6, 5, "t2"), requested(8, "agent", undefined, "kid")],
    messages: { 1: user(1, "x".repeat(7000), "agent"), 5: user(5, "Теперь проверь импорт", "agent") },
  });
  const result = await evidenceReader(requestLog())(threads, "main", false, new AbortController().signal);
  expect(result.initial).toMatchObject({ by: "parent", cut: true });
  expect(result.initial?.text).toHaveLength(6000);
  expect(result.requests).toMatchObject([{ seq: 5, by: "parent" }]);
});

test("a message from another thread is not taken for the first task", async () => {
  const { threads } = api({
    requests: [requested(1, "agent", undefined, "kid"), requested(3, "agent", undefined, "dad")],
    messages: { 1: user(1, "Готово", "agent"), 3: user(3, "Проверь импорт", "agent") },
  });
  const result = await evidenceReader(requestLog())(threads, "main", false, new AbortController().signal);
  expect(result.initial).toMatchObject({ seq: 3, by: "parent" });
});

test("without a request from the user the reply says how far it looked", async () => {
  const requests: Event[] = [];
  for (let i = 0; i < 150; i++) requests.push(requested(100 + i, "system", "child-completed"));
  const { threads } = api({ requests });
  const result = await evidenceReader(requestLog())(threads, "main", false, new AbortController().signal);
  expect(result.requests).toEqual([]);
  expect(result.scanned.complete).toBe(true);
  expect(result.scanned.count).toBe(150);
});

test("edits by subagents, failed edits and other commands after a check withdraw its freshness", async () => {
  const requests = [requested(1, "user"), accepted(2, 1, "a")];
  const messages = { 1: user(1, "Почини форматирование") };
  const check = (seq: number) => event(seq, command("npm test", 0));
  const scenarios: [Event[], object][] = [
    [[check(5), event(6, file("/Users/me/a.ts", { parentToolCallId: "sub" }))], { afterEdit: true, nested: false }],
    [[check(5), event(6, file("/Users/me/a.ts", { status: "failed" }))], { afterEdit: true }],
    [[check(5), event(6, command("git checkout -- a.ts", 0))], { afterEdit: false, afterCommand: true }],
    [[check(5), event(6, { ...command("node fix.js", 0), parentToolCallId: "sub" })], { afterCommand: true }],
    [[check(5), event(6, command("git status && git diff", 0))], { afterEdit: false, afterCommand: false }],
    [[event(5, command("npm test && node deploy.js", 0))], { afterCommand: true }],
  ];
  for (const [items, flags] of scenarios) {
    const { threads } = api({ requests, messages, items });
    const result = await evidenceReader(requestLog())(threads, "main", false, new AbortController().signal);
    expect(result.checks[0]).toMatchObject({ ...flags, anchor: 1 });
  }
  const { threads } = api({ requests, messages, items: [event(4, file("/Users/me/private/format.ts", { parentToolCallId: "sub" }))] });
  const result = await evidenceReader(requestLog())(threads, "main", false, new AbortController().signal);
  expect(result.edits).toEqual([{ file: "format.ts", kind: "update", anchor: 1, at: 4000, seq: 4, nested: true, failed: false }]);
  expect(JSON.stringify(result)).not.toContain("private");
});

test("evidence is reused for ten seconds and then read again only after the last seen event", async () => {
  const items = [event(5, command("npm test", 0))];
  const { threads, calls } = api({ requests: [requested(1, "user"), accepted(2, 1, "a")], messages: { 1: user(1, "Почини") }, items });
  const read = evidenceReader(requestLog());
  await read(threads, "main", false, new AbortController().signal);
  const first = calls.length;
  await read(threads, "main", false, new AbortController().signal);
  expect(calls.length).toBe(first);
  items.push(event(9, file()));
  const later = await read(threads, "main", true, new AbortController().signal);
  const fresh = calls.slice(first);
  expect(fresh.find((c) => c.types.includes("item/completed"))).toMatchObject({ order: "asc", afterSeq: 5 });
  expect(fresh.some((c) => c.types.includes("client/turn/requested") && c.order === "desc")).toBe(false);
  expect(later.checks[0]).toMatchObject({ afterEdit: true });
});

test("an unanswered form stays open through notice turns and closes with the next task", () => {
  const requests: Request[] = [
    { seq: 1, at: 1, id: "a", by: "user", kind: "", turn: "t1", acceptedSeq: 2, rejected: false },
    { seq: 8, at: 8, id: "b", by: "system", kind: "child-completed", turn: "n1", acceptedSeq: 9, rejected: false },
  ];
  const said = [
    { seq: 5, at: 5, turn: "t1", titles: ["Where to store", "What after sign-in"] },
    { seq: 10, at: 10, turn: "n1", titles: null },
  ];
  expect(openForm(said, requests, 1)).toEqual({ seq: 5, at: 5, titles: ["Where to store", "What after sign-in"] });
  expect(openForm(said, requests, 6)).toBeNull();
  expect(openForm([...said, { seq: 12, at: 12, turn: "t2", titles: null }], [...requests, { ...requests[0], seq: 11, id: "c", turn: "t2" }], 1)).toBeNull();
});

test("a prohibition never reads as done, and names of things must agree", () => {
  const plan = [
    { text: "Изменить файл config.ts", status: "completed" as const },
    { text: "Удалить старые миграции базы", status: "completed" as const },
    { text: "Добавить импорт рецептов из CSV", status: "completed" as const },
  ];
  const facts = { edits: [{ file: "config.ts", kind: "update" as const, seq: 3, at: 3, anchor: 1, nested: false, failed: false }] };
  const result = matchRequest(
    "Доработка:\n- Не трогать файл config.ts\n- Не удалять старые миграции базы\n- Добавить импорт рецептов из PDF\nНе коммить без проверки.",
    plan,
    facts,
  );
  expect(result.points.map((p) => [p.negated, p.step?.text ?? null, p.files.length])).toEqual([
    [true, "Изменить файл config.ts", 1],
    [true, "Удалить старые миграции базы", 0],
    [false, null, 0],
    [true, null, 0],
  ]);
  expect(related("Найти заголовки таблиц", "Разобрать заголовки таблиц")).toBe(true);
  expect(related("Сверить порции и единицы измерения", "Привести порции и единицы измерения к одному виду")).toBe(true);
  expect(matchRequest("Проверить выгрузку отчёта", [plan[0], plan[0]].map((s) => ({ ...s, text: "Проверить выгрузку отчёта" })), facts).points[0]).toMatchObject({ step: null, ambiguous: true });
  // The same rules for a request in English, with either apostrophe.
  const english = matchRequest("Rework:\n- Don’t touch config.ts\n- Add recipe import from PDF\nNever commit without a check.", [{ text: "Change config.ts", status: "completed" }], facts);
  expect(english.points.map((p) => [p.negated, p.files.length])).toEqual([[true, 1], [false, 0], [true, 0]]);
  expect(points("Сделай отчёт. Без графиков; только таблица.")).toEqual(["Сделай отчёт.", "Без графиков;", "только таблица."]);
  const begin = performance.now();
  matchRequest("a".repeat(400_000), plan, facts);
  matchRequest("\n".repeat(400_000), plan, facts);
  matchRequest("не ".repeat(130_000), plan, facts);
  expect(performance.now() - begin).toBeLessThan(500);
});

test("explicit waits suppress forecasts and do not follow mere membership", () => {
  const waiting = describe(focus, [event(1, command("bb thread wait thr_a"), "item/started")], null, [], 2000);
  expect(waiting.waitingFor).toEqual(["thr_a"]);
  const done = describe(
    focus,
    [event(1, command("bb thread wait thr_a"), "item/started"), event(2, command("bb thread wait thr_a", 0))],
    null,
    [],
    3000,
  );
  expect(done.waitingFor).toEqual([]);
  const child = { ...row, id: "thr_b", parent: "main" };
  const report = { at: 3000, pending: 0, missing: 0, rows: [waiting, child] };
  expect(dependencies(waiting, report)).toMatchObject({ related: [child], rest: ["thr_a"] });
  expect(confidence(waiting, report, 3000, en)).toContain("waits for");
});

test("time confidence drops when steps vary, telemetry is incomplete or the plan is old", () => {
  const r: Entry = { ...row, estimate: { at: 200000, samples: 5, shortest: 20000, longest: 30000 } };
  const report = { at: 100000, pending: 0, missing: 0, rows: [r] };
  expect(confidence(r, report, report.at, en)).toContain("medium");
  expect(confidence({ ...r, estimate: { ...r.estimate!, longest: 90000 } }, report, report.at, en)).toContain("low");
  expect(confidence(r, { ...report, pending: 1 }, report.at, en)).toContain("incomplete");
  expect(confidence({ ...r, partial: true }, report, report.at, en)).toContain("incomplete");
  expect(confidence({ ...r, planOld: true, estimate: null }, report, report.at, en)).toContain("earlier turn");
});
