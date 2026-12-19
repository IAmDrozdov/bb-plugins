// The records the engine writes, read leniently, and the logic both the server and the page need.
import { z } from "zod";

/** An id or a log name: a plain file name that cannot climb out of its folder. */
export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const idSchema = z.string().regex(ID_PATTERN);

/** A `running` audit older than this is dead. */
const DEAD_RUN_MS = 20 * 60_000;
/** A moving fix whose record is untouched for this long got stuck. */
const QUIET_FIX_MS = 60 * 60_000;
const MAX_FINDINGS = 1000;

// Every field has a fallback: a damaged or unknown value must not break the page.
const text = (max: number) =>
  z
    .string()
    .catch("")
    .transform((value) => (value.length > max ? `${value.slice(0, max - 1)}…` : value));
const word = z
  .string()
  .catch("")
  .transform((value) => value.slice(0, 40));
const optional = (max: number) =>
  z
    .string()
    .nullable()
    .catch(null)
    .transform((value) => (value === null || value === "" ? null : value.slice(0, max)));
const count = z.number().finite().min(0).nullable().catch(null);
const flag = z.boolean().catch(false);
const time = z
  .string()
  .max(40)
  .refine((value) => Number.isFinite(Date.parse(value)))
  .nullable()
  .catch(null);

/** Only `https:` addresses become links. */
export function safeUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "" ? url.href : null;
  } catch {
    return null;
  }
}
const link = z.string().nullable().catch(null).transform(safeUrl);

/** A list that drops the entries it cannot read and stops at `max`. */
function list<T extends z.ZodType>(item: T, max: number) {
  return z
    .array(z.unknown())
    .catch([])
    .transform((values): z.output<T>[] => {
      const read: z.output<T>[] = [];
      for (const value of values) {
        if (read.length >= max) break;
        const parsed = item.safeParse(value);
        if (parsed.success) read.push(parsed.data);
      }
      return read;
    });
}
const line = (max: number) => z.string().transform((value) => value.slice(0, max));

const checkSchema = z.object({
  id: word,
  title: text(120),
  status: word,
  durationMs: count,
  scope: text(300),
  findings: count,
  details: list(line(600), 60),
});
export type Check = z.output<typeof checkSchema>;

const targetResultSchema = z.object({
  id: text(128),
  name: text(120),
  path: text(1000),
  status: word,
  checks: list(checkSchema, 20),
});
export type TargetResult = z.output<typeof targetResultSchema>;

const sourceSchema = z.object({ id: word, title: text(160), status: word, asOf: time, note: text(600) });

const newsItemSchema = z.object({
  title: text(400),
  url: link,
  source: text(120),
  publishedAt: time,
  component: text(120),
  kind: word,
  why: text(1000),
});

const newsSchema = z
  .object({ seen: count, aboutUs: count, kept: count, items: list(newsItemSchema, 100) })
  .catch({ seen: null, aboutUs: null, kept: null, items: [] });

export const findingSchema = z.object({
  key: text(400),
  ids: list(line(80), 20),
  target: text(128),
  check: word,
  component: text(160),
  where: list(line(200), 30),
  installed: optional(120),
  fixed: optional(120),
  severity: word,
  exploited: flag,
  epss: z.number().min(0).max(1).nullable().catch(null),
  internetFacing: flag,
  title: text(600),
  url: link,
  decision: word,
  reason: text(1000),
  state: word,
  isNew: flag,
  firstSeenAt: time,
  fixId: idSchema.nullable().catch(null),
});
export type Finding = z.output<typeof findingSchema>;

const messageSchema = z.object({ at: time, text: text(4000), sent: flag });

const proofSchema = z.object({ title: text(200), status: word, note: text(600) });

const errorSchema = z
  .object({ stage: text(120), message: text(2000) })
  .nullable()
  .catch(null);

const runRecordSchema = z.object({
  startedAt: time,
  finishedAt: time,
  status: word,
  verdict: word,
  headline: text(600),
  error: errorSchema,
  proof: list(proofSchema, 30),
  proofLine: text(300),
  targets: list(targetResultSchema, 100),
  sources: list(sourceSchema, 60),
  news: newsSchema,
  findings: list(findingSchema, MAX_FINDINGS),
  fixIds: list(idSchema, 50),
  messages: list(messageSchema, 50),
});

const gateSchema = z.object({
  id: z.union([z.number().finite(), z.string().max(40)]).catch(""),
  title: text(300),
  status: word,
  note: text(1000),
});
export type Gate = z.output<typeof gateSchema>;

const stepSchema = z.object({
  id: word,
  group: word,
  title: text(200),
  status: word,
  startedAt: time,
  finishedAt: time,
  note: text(2000),
  log: idSchema.nullable().catch(null),
});
export type Step = z.output<typeof stepSchema>;

const changeSchema = z.object({ component: text(160), from: optional(120), to: optional(120), file: optional(400) });

const fixRecordSchema = z.object({
  target: text(128),
  runId: idSchema.nullable().catch(null),
  createdAt: time,
  finishedAt: time,
  status: word,
  mode: word,
  title: text(300),
  why: text(3000),
  changes: list(changeSchema, 100),
  gates: list(gateSchema, 40),
  steps: list(stepSchema, 40),
  approval: z
    .object({ required: flag, decision: optional(40), at: time })
    .catch({ required: false, decision: null, at: null }),
  commit: z
    .object({ hash: text(64), pushed: flag, note: text(600) })
    .nullable()
    .catch(null),
});

/** How an audit stands now. */
export const runStateSchema = z.enum(["running", "interrupted", "ok", "failed", "unknown"]);
export type RunState = z.infer<typeof runStateSchema>;

export function runState(run: { status: string; startedAt: string | null }, now: number): RunState {
  if (run.status === "ok" || run.status === "failed") return run.status;
  if (run.status !== "running") return "unknown";
  return run.startedAt === null || now - Date.parse(run.startedAt) > DEAD_RUN_MS ? "interrupted" : "running";
}

/** `20300514T071500Z`, also inside `fix-20300514T071639Z`, as an ISO time. */
export function idTime(id: string): string | null {
  const match = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/.exec(id);
  if (match === null) return null;
  const iso = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`;
  return Number.isFinite(Date.parse(iso)) ? iso : null;
}

export const runDetailSchema = runRecordSchema.extend({
  id: idSchema,
  state: runStateSchema,
  /** How many findings the file holds; `findings` keeps the first MAX_FINDINGS. */
  findingsTotal: z.number(),
});
export type RunDetail = z.output<typeof runDetailSchema>;

const compactStepSchema = z.object({ id: word, group: word, title: text(200), status: word });
export type CompactStep = z.output<typeof compactStepSchema>;

export const fixSummarySchema = z.object({
  id: idSchema,
  runId: idSchema.nullable(),
  title: text(300),
  status: word,
  createdAt: time,
  finishedAt: time,
  steps: z.array(compactStepSchema),
  /** Why it did not work: the note of the step that failed. */
  failure: text(300),
  /** When the file last changed. */
  updatedAt: z.number(),
  /** Should move by itself, but its record has not changed for too long. */
  stalled: z.boolean(),
});
export type FixSummary = z.output<typeof fixSummarySchema>;

export const fixDetailSchema = fixRecordSchema.extend({
  id: idSchema,
  updatedAt: z.number(),
  stalled: z.boolean(),
  hasDiff: z.boolean(),
});
export type FixDetail = z.output<typeof fixDetailSchema>;

export const runSummarySchema = z.object({
  id: idSchema,
  state: runStateSchema,
  startedAt: time,
  verdict: word,
  headline: text(600),
  error: errorSchema,
  proofLine: text(300),
  /** The check that runs now. */
  current: text(260),
  /** How many proofs the record holds, and what is not right inside an audit that ended well. */
  proofs: z.number(),
  failedProofs: z.number(),
  failedChecks: z.number(),
  failedSources: z.number(),
  /** Components with a dangerous finding that no fix takes care of. */
  unfixed: z.array(text(160)),
  fixIds: z.array(idSchema),
});
export type RunSummary = z.output<typeof runSummarySchema>;

const SEVERITIES = ["critical", "high", "medium", "low", "unknown"];
export const severityRank = (severity: string) => {
  const rank = SEVERITIES.indexOf(severity);
  return rank === -1 ? SEVERITIES.length : rank;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A run file's content, or null when it is not a record at all. */
export function parseRun(id: string, raw: unknown, now: number): RunDetail | null {
  if (!isRecord(raw)) return null;
  const parsed = runRecordSchema.safeParse(raw);
  if (!parsed.success) return null;
  const run = parsed.data;
  const startedAt = run.startedAt ?? idTime(id);
  return {
    ...run,
    id,
    startedAt,
    state: runState({ status: run.status, startedAt }, now),
    findingsTotal: Array.isArray(raw.findings) ? Math.max(run.findings.length, raw.findings.length) : 0,
  };
}

/** Needs the owner, and no fix was made for it. Without a state it counts: nothing unknown is good. */
const isUnfixed = ({ decision, state, fixId }: Finding) =>
  fixId === null && state !== "fixed" && (decision === "stop" || decision === "fix" || (decision === "message" && state !== "known"));

/** Checks that did not end well. A skipped one had nothing to look at, but all skipped means nothing was checked. */
function unfinished(targets: readonly TargetResult[]): number {
  const checks = targets.flatMap((target) => target.checks);
  const bad = checks.filter(({ status }) => status !== "ok" && status !== "skipped").length + targets.filter((target) => target.status === "failed" && target.checks.length === 0).length;
  return bad > 0 || checks.some(({ status }) => status === "ok") ? bad : 1;
}

export function summarizeRun(run: RunDetail): RunSummary {
  let current = "";
  if (run.state === "running")
    for (const target of run.targets)
      for (const check of target.checks)
        if (current === "" && check.status === "running") current = `${target.name}: ${check.title}`;
  const { id, state, startedAt, verdict, headline, error, proofLine, fixIds } = run;
  return {
    id, state, startedAt, verdict, headline, error, proofLine, current, fixIds,
    proofs: run.proof.length,
    failedProofs: run.proof.filter(({ status }) => status !== "ok").length,
    failedChecks: unfinished(run.targets),
    failedSources: run.sources.filter(({ status }) => status === "failed").length,
    unfixed: [...new Set(run.findings.filter(isUnfixed).map(({ component, title }) => (component || title).slice(0, 160)))].slice(0, 20),
  };
}

export function parseFix(id: string, raw: unknown, updatedAt: number, now: number): FixDetail | null {
  if (!isRecord(raw)) return null;
  const parsed = fixRecordSchema.safeParse(raw);
  if (!parsed.success) return null;
  const fix = parsed.data;
  return {
    ...fix,
    id,
    updatedAt,
    stalled: isStalled({ status: fix.status, updatedAt }, now),
    createdAt: fix.createdAt ?? idTime(id),
    hasDiff: typeof raw.diff === "string" && raw.diff.trim() !== "",
  };
}

export function summarizeFix(fix: FixDetail): FixSummary {
  return {
    id: fix.id,
    runId: fix.runId,
    title: fix.title,
    status: fix.status,
    createdAt: fix.createdAt,
    finishedAt: fix.finishedAt,
    steps: fix.steps.map(({ id, group, title, status }) => ({ id, group, title, status })),
    failure: (fix.steps.find((step) => step.status === "failed" && step.note !== "")?.note ?? "").slice(0, 300),
    updatedAt: fix.updatedAt,
    stalled: fix.stalled,
  };
}

export function damagedFix(id: string): FixSummary {
  return { id, runId: null, title: "Запись исправления не читается", status: "damaged", createdAt: idTime(id), finishedAt: null, steps: [], failure: "", updatedAt: 0, stalled: false };
}

export const isWaiting = (fix: { status: string }) => fix.status === "awaiting-approval";
/** Should move by itself; `isMoving` when it really does. */
export const inWork = (fix: { status: string }) => fix.status === "preparing" || fix.status === "running";
export const isStalled = (fix: { status: string; updatedAt: number }, now: number) => inWork(fix) && now - fix.updatedAt >= QUIET_FIX_MS;
export const isMoving = (fix: { status: string; stalled?: boolean }) => inWork(fix) && fix.stalled !== true;

/** When the summaries change by the clock alone: a running audit dies or a fix gets stuck. */
export function nextTurn({ runs, fixes }: { runs: readonly RunSummary[]; fixes: readonly FixSummary[] }, now: number): number | null {
  const turns = runs
    .filter((run) => run.state === "running" && run.startedAt !== null)
    .map((run) => Date.parse(run.startedAt!) + DEAD_RUN_MS + 1);
  for (const fix of fixes) if (isMoving(fix)) turns.push(fix.updatedAt + QUIET_FIX_MS + 1);
  const next = Math.min(...turns.filter((turn) => turn > now));
  return Number.isFinite(next) ? next : null;
}

/** One part per file, because bb's diff viewer takes a patch for exactly one file. */
export function splitDiff(diff: string): { path: string; patch: string }[] {
  const lines = diff.split("\n");
  const starts: number[] = [];
  lines.forEach((text, index) => {
    if (text.startsWith("diff --git ")) starts.push(index);
    else if (text.startsWith("--- ") && (lines[index + 1] ?? "").startsWith("+++ ")) {
      // The `---` line of a `diff --git` block belongs to that block.
      const open = starts[starts.length - 1];
      const inBlock =
        open !== undefined &&
        lines[open]!.startsWith("diff --git ") &&
        !lines.slice(open + 1, index).some((between) => between.startsWith("--- ") || between.startsWith("@@"));
      if (!inBlock) starts.push(index);
    }
  });
  if (starts.length === 0) return diff.trim() === "" ? [] : [{ path: "", patch: diff }];
  return starts.map((start, index) => {
    const part = lines.slice(start, starts[index + 1] ?? lines.length);
    const name = (prefix: string) => part.find((text) => text.startsWith(prefix))?.slice(prefix.length).split("\t")[0];
    const after = name("+++ ");
    const path = after === undefined || after === "/dev/null" ? (name("--- ") ?? "") : after;
    return { path: path.replace(/^[ab]\//, ""), patch: part.join("\n") };
  });
}

export const CHECKS = ["server", "packages", "code", "infra"] as const;
export const checkIdSchema = z.enum(CHECKS);
export type CheckId = z.infer<typeof checkIdSchema>;
export const FIX_MODES = ["off", "ask", "auto"] as const;
export const fixModeSchema = z.enum(FIX_MODES);
export type FixMode = z.infer<typeof fixModeSchema>;
