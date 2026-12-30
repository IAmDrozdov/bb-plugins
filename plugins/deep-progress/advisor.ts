import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { z } from "zod";
import type { Entry, Evidence, Report } from "./schema";
import { canEstimate, PAUSE_MS } from "./ai-forecast";
import { maskSecrets } from "./secrets";
import { stringsFor, type Strings } from "./strings";
import { actionText, checkName } from "./view";

const text = z.string().trim().min(1).max(240);
const minutes = z.int().min(1).max(1440);
const answer = z.strictObject({
  range: z.strictObject({ min: minutes, max: minutes }).nullable(),
  confidence: z.enum(["low", "medium"]),
  assessment: text,
  steps: z
    .array(
      z.strictObject({
        status: z.enum(["done", "current", "next"]),
        text: text.max(120),
      }),
    )
    .max(5),
});
const advice = answer.extend({ at: z.number(), limited: z.boolean() });
export type Advice = z.infer<typeof advice>;
export const advisorMethod = {
  input: z.strictObject({
    threadId: z.string().trim().min(1).max(160),
    start: z.number().nullable(),
    working: z.boolean(),
  }),
  output: z.union([
    z.object({ advice }),
    z.object({ error: z.enum(["busy", "changed", "missing", "timeout", "invalid", "failed"]) }),
    /** Claude was asked about this thread a moment ago: the seconds until it can be asked again. */
    z.object({ wait: z.int().min(1) }),
  ]),
};

function clean(value: string, limit: number) {
  return maskSecrets(value.slice(0, limit)).replace(/[\u0000-\u001f]+/g, " ").trim();
}

export function snapshot(row: Entry, facts: Evidence, report: Report, t: Strings) {
  const children = report.rows.filter((r) => r.parent === row.id && !r.archived);
  const updates = facts.requests.filter((r) => !r.queued);
  const latest = updates[0]?.seq ?? facts.initial?.seq ?? 0;
  const limited = !!(
    row.partial ||
    facts.incomplete ||
    facts.limited ||
    !facts.scanned.complete ||
    !facts.initial ||
    facts.initial.cut ||
    facts.initial.text.length > 1200 ||
    row.plan.length > 10 ||
    updates.some((r) => r.cut || r.text.length > 600) ||
    updates.length > 3 ||
    report.missing ||
    report.pending
  );
  return {
    limited,
    allowTime: canEstimate(row),
    task: clean(facts.initial?.text || row.title, 1200),
    updates: updates
      .slice(0, 3)
      .reverse()
      .map((r) => clean(r.text, 600)),
    state: row.state,
    elapsedMinutes: row.start ? Math.max(0, Math.round((report.at - row.start) / 60000)) : null,
    action: clean(actionText(row, t), 120),
    message: clean(row.message || facts.reply?.text || "", 400),
    plan: row.planOld
      ? []
      : row.plan.slice(0, 10).map((s) => ({ status: s.status, text: clean(s.text, 120) })),
    edits: facts.edits.slice(0, 12).map(({ file, kind, failed, seq }) => ({
      file: clean(file.split(/[/\\]/).at(-1) || "", 80),
      kind,
      failed,
      beforeLatestRequest: seq < latest,
    })),
    checks: facts.checks
      .slice(0, 8)
      .map(({ name, label, result, basis, passed, failed, part, afterEdit, afterCommand, seq }) => ({
        name: clean(checkName({ name, label }, t), 60),
        result,
        basis,
        passed,
        failed,
        part,
        afterEdit,
        afterCommand,
        beforeLatestRequest: seq < latest,
      })),
    children: children.reduce<Record<string, number>>((counts, child) => {
      counts[child.state] = (counts[child.state] || 0) + 1;
      return counts;
    }, {}),
  };
}

/**
 * The environment without what makes Claude Code bill an API key or a cloud account: with `-p` such a key
 * wins over the subscription. CLAUDE_CODE_OAUTH_TOKEN stays, it is a sign-in to the subscription.
 */
export function subscriptionEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const billed = /^(?:ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_API_KEY|AWS_BEARER_TOKEN_BEDROCK$)/i;
  return Object.fromEntries(Object.entries(env).filter(([name]) => !billed.test(name)));
}

function askClaude(input: string, signal: AbortSignal, instructions: string) {
  const args = [
    "-p",
    "--safe-mode",
    "--strict-mcp-config",
    "--tools",
    "",
    "--permission-mode",
    "dontAsk",
    "--no-session-persistence",
    "--model",
    "sonnet",
    "--effort",
    "low",
    "--system-prompt",
    instructions,
    "--output-format",
    "json",
    "--json-schema",
    JSON.stringify(z.toJSONSchema(answer, { target: "draft-7" })),
  ];
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      "claude",
      args,
      {
        cwd: tmpdir(),
        env: subscriptionEnv(process.env),
        signal,
        maxBuffer: 128 * 1024,
        killSignal: "SIGKILL",
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });
}

type Input = z.infer<typeof advisorMethod.input>;
type Result = z.infer<typeof advisorMethod.output>;
type Read<T> = (id: string, signal: AbortSignal) => Promise<T>;

export function createAdvisor(
  progress: Read<Report>,
  evidence: Read<Evidence>,
  language: () => Promise<unknown>,
  ask = askClaude,
) {
  const running = new Map<string, Promise<Result>>();
  /** When Claude was last asked about each thread. The window waits too, but any local program can call the RPC. */
  const asked = new Map<string, number>();
  function pause(threadId: string) {
    const passed = Date.now() - (asked.get(threadId) ?? -Infinity);
    return passed >= 0 && passed < PAUSE_MS ? { wait: Math.ceil((PAUSE_MS - passed) / 1000) } : null;
  }
  async function run({ threadId, start, working }: Input, signal: AbortSignal): Promise<Result> {
    try {
      const report = await progress(threadId, signal);
      const row = report.rows.find((r) => r.id === threadId);
      if (
        !row ||
        row.stale ||
        row.deferred ||
        row.state === "unknown" ||
        row.start !== start ||
        (row.state === "working") !== working
      )
        return { error: "changed" };
      const facts = await evidence(threadId, signal);
      const t = stringsFor(await language());
      signal.throwIfAborted();
      const data = snapshot(row, facts, report, t);
      // Another turn of this thread may have asked while this one was reading.
      const early = pause(threadId);
      if (early) return early;
      for (const id of asked.keys()) if (!pause(id)) asked.delete(id);
      asked.set(threadId, Date.now());
      const raw = await ask(JSON.stringify(data), signal, t.prompt);
      const parsed = answer.safeParse(JSON.parse(raw).structured_output);
      if (!parsed.success) return { error: "invalid" };
      const { range, confidence } = parsed.data;
      return {
        advice: {
          ...parsed.data,
          range: data.allowTime && range && range.min < range.max ? range : null,
          confidence: data.limited ? "low" : confidence,
          limited: data.limited,
          at: report.at,
        },
      };
    } catch (error) {
      if (signal.aborted) return { error: "timeout" };
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        asked.delete(threadId); // nothing was started
        return { error: "missing" };
      }
      return { error: error instanceof SyntaxError ? "invalid" : "failed" };
    }
  }
  return (input: Input, signal: AbortSignal): Promise<Result> => {
    const key = JSON.stringify([input.threadId, input.start, input.working]);
    const same = running.get(key);
    if (same) return same;
    const early = pause(input.threadId);
    if (early) return Promise.resolve(early);
    if (running.size >= 2) return Promise.resolve({ error: "busy" });
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
    const job = run(input, deadline).finally(() => running.delete(key));
    running.set(key, job);
    return job;
  };
}
