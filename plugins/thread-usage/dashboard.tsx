import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { AgentInspector } from "./agent-details";
import { AnimatedHeight } from "./motion";
import { Icon } from "./components/ui/icon";
import { byAgent, percent, share, byModel, byTool, duration, sumTokens, summarize, union } from "./metrics";
import type { Call, Report, Span, Thread, Tokens, Workflow } from "./schema";

type View = "Overview" | "Timeline" | "LLM calls" | "Tools" | "Workflows";
const views: View[] = ["Overview", "Timeline", "LLM calls", "Tools", "Workflows"];
const fmt = new Intl.NumberFormat("en-US");
const number = (n: number) => fmt.format(n);
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "medium", hour12: false }).format;
const stamp = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
}).format;
function time(ms: number) {
  if (ms < 1000) return ms + " ms";
  if (ms < 60000) return (ms / 1000).toFixed(1) + "s";
  const seconds = Math.floor(ms / 1000);
  return seconds >= 3600
    ? Math.floor(seconds / 3600) + "h " + Math.floor((seconds / 60) % 60) + "m"
    : Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";
}
const spanLabel = (s: Span) => stamp(s.start) + " – " + clock(s.end) + " · " + time(s.end - s.start);
const fresh = (t: Tokens) => Math.max(0, t.input - t.read - t.write);
const details = (t: Tokens) =>
  number(t.total) + " tokens · " + number(t.input) + " in · " + number(t.output) + " out";

function Summary({ summary: s }: { summary: ReturnType<typeof summarize> }) {
  const tokens = s.tokens;
  const elapsed = s.end - s.start;
  const parts = [
    ["Cache read", tokens.read, "read"],
    ["Cache write", tokens.write, "write"],
    ["Fresh input", fresh(tokens), "fresh"],
    ["Output", tokens.output, "out"],
  ] as const;
  return (
    <div className="tu-summary">
      <section className="tu-card">
        <div className="tu-kicker">
          <Icon name="Clock" /> Active time
        </div>
        <div className="tu-value">
          <b>{elapsed ? time(s.active) : "—"}</b>
          {elapsed > 0 && <span>of {time(elapsed)} elapsed</span>}
        </div>
        {elapsed > 0 ? (
          <>
            <div className="tu-bar tu-idle" aria-hidden>
              <i className="tu-fresh" style={{ width: share(s.active, elapsed) }} />
            </div>
            <div className="tu-pair">
              <span>
                <i className="tu-dot tu-fresh" />
                Active <strong>{percent(s.active, elapsed)}</strong>
              </span>
              <span>
                <i className="tu-dot tu-idle" />
                Idle <strong>{time(s.idle)}</strong>
              </span>
            </div>
          </>
        ) : (
          <span className="tu-muted">No timed activity yet.</span>
        )}
        <div className="tu-times">
          <span>
            Model <strong>{s.responses.length ? "≈ " + time(s.llm) : "—"}</strong>
          </span>
          <span>
            Tools <strong>{time(s.toolTime)}</strong>
          </span>
          {s.workflowTime > 0 && (
            <span>
              Workflows <strong>{time(s.workflowTime)}</strong>
            </span>
          )}
        </div>
        <span className="tu-caption">Parallel work counts once in active time.</span>
      </section>
      <section className="tu-card">
        <div className="tu-kicker">
          <Icon name="Layers" /> Total tokens
        </div>
        <div className="tu-value">
          <b>{tokens.total ? number(tokens.total) : "—"}</b>
          {s.responses.length > 0 && (
            <span>
              {number(s.responses.length)}
              {s.partial && "+"} model {s.responses.length === 1 ? "call" : "calls"}
            </span>
          )}
        </div>
        {tokens.total ? (
          <>
            <div className="tu-bar" aria-hidden>
              {parts.map(([label, count, color]) => (
                <i key={label} className={"tu-" + color} style={{ width: share(count, tokens.total) }} />
              ))}
            </div>
            {parts.map(([label, count, color]) => (
              <div className="tu-part" key={label}>
                <span>
                  <i className={"tu-dot tu-" + color} />
                  {label}
                </span>
                <strong>{number(count)}</strong>
                <span>{percent(count, tokens.total)}</span>
              </div>
            ))}
            {tokens.reasoning > 0 && (
              <span className="tu-caption">Output includes {number(tokens.reasoning)} reasoning tokens.</span>
            )}
          </>
        ) : (
          <span className="tu-muted">No token data available.</span>
        )}
      </section>
    </div>
  );
}

function ThreadRow({
  thread: t,
  runs,
  level,
  total,
  select,
  open,
  multiple,
}: {
  thread: Thread;
  runs: Workflow[];
  level: number;
  total: number;
  multiple: boolean;
  select: ChartProps["select"];
  open: ChartProps["open"];
}) {
  const [expanded, toggle] = useState(false);
  const s = useMemo(
    () =>
      summarize(
        [t],
        runs.filter((r) => r.start && r.owner === t.id),
      ),
    [t, runs],
  );
  const agents = useMemo(() => byAgent(s.responses), [s]);
  const status = [t.provider, t.status, t.hidden && "hidden", t.archived && "archived"]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="tu-thread">
      <button className="tu-columns" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
        <span className="tu-name" style={{ paddingLeft: Math.min(level, 3) * 14 }}>
          {level > 0 && <span aria-hidden>↳</span>}
          <span title={t.title}>{t.title}</span>
          <Icon name="ChevronRight" />
        </span>
        <span data-label="Active">{s.active ? time(s.active) : "—"}</span>
        <span data-label="Calls">
          {s.responses.length ? number(s.responses.length) + (s.partial ? "+" : "") : "—"}
        </span>
        <span data-label="Tokens">{s.calls.length ? number(s.tokens.total) : "—"}</span>
        <span className="tu-share">
          <span>
            <i style={{ width: share(s.tokens.total, total) }} />
          </span>
          {s.calls.length && total ? percent(s.tokens.total, total) : "—"}
        </span>
      </button>
      <AnimatedHeight collapsed={!expanded}>
        <div className="tu-extra">
          <div className="tu-row tu-between">
            <span className="tu-muted">{status}</span>
            <div className="tu-row">
              {multiple && (
                <button className="tu-link" onClick={() => select(t.id)}>
                  Focus timeline
                </button>
              )}
              <button className="tu-link" onClick={() => open(t.id)}>
                Open thread ↗
              </button>
            </div>
          </div>
          <div className="tu-row tu-key">
            {s.calls.length > 0 && (
              <>
                <span>
                  Input <b>{number(s.tokens.input)}</b>
                </span>
                <span>
                  Output <b>{number(s.tokens.output)}</b>
                </span>
                <span>
                  Cache read <b>{number(s.tokens.read)}</b>
                </span>
                <span>
                  Cache write <b>{number(s.tokens.write)}</b>
                </span>
              </>
            )}
            <span>
              Tools <b>{number(t.tools.length)}</b>
            </span>
          </div>
          {agents.length > 0 && <div className="tu-muted">Included in this thread</div>}
          {agents.map(({ agent, calls, tokens, model }) => (
            <div key={agent} className="tu-row tu-between">
              <span>
                {agent} · {model}
              </span>
              <span>
                {number(calls)} {calls === 1 ? "call" : "calls"} · {number(tokens.input)} in ·{" "}
                {number(tokens.output)} out
              </span>
            </div>
          ))}
        </div>
      </AnimatedHeight>
    </div>
  );
}

function Overview({
  threads,
  runs,
  select,
  open,
  summary,
}: ChartProps & { summary: ReturnType<typeof summarize> }) {
  return (
    <>
      <div className="tu-list">
        <div className="tu-columns tu-labels">
          <span>{threads.length === 1 ? "Thread" : "Threads (" + threads.length + ")"}</span>
          <span>Active</span>
          <span>Calls</span>
          <span>Tokens</span>
          <span>Token share</span>
        </div>
        {threads.map((t) => (
          <ThreadRow
            key={t.id}
            thread={t}
            runs={runs}
            select={select}
            open={open}
            level={depth(t, threads)}
            total={summary.tokens.total}
            multiple={threads.length > 1}
          />
        ))}
      </div>
      {summary.calls.length > 0 && (
        <div>
          <strong>By model</strong>
          <Models calls={summary.calls} />
        </div>
      )}
    </>
  );
}

function depth(t: Thread, all: Thread[]) {
  let parent = t.parent,
    level = 0;
  while (parent && level < 8) {
    const next = all.find((x) => x.id === parent);
    if (!next) break;
    parent = next.parent;
    level++;
  }
  return level;
}

type ChartProps = {
  threads: Thread[];
  runs: Workflow[];
  select: (id: string) => void;
  open: (id: string) => void;
};
// Keep thousands of bars and date labels stable when the pointer crosses the chart.
function buildChart(
  { threads, runs, select, open }: ChartProps,
  compact: boolean,
  separate: boolean,
  pick: (index: number) => void,
) {
  const segments: string[] = [];
  const all = [
    ...threads.flatMap((t) => [...t.turns, ...t.tools, ...t.calls.filter((c) => c.source !== "aggregate")]),
    ...runs.filter((w) => w.start),
  ];
  const spans = union(all);
  const start = spans[0]?.start,
    end = spans.at(-1)?.end;
  if (start == null || end == null) return null;
  const elapsed = end - start,
    active = duration(spans);
  const fold = compact && elapsed > active;
  const scale = (at: number) => {
    if (!fold) return ((at - start) / Math.max(elapsed, 1)) * 100;
    let ms = 0;
    for (const s of spans) {
      if (s.start >= at) break;
      ms += Math.min(at, s.end) - s.start;
    }
    return (ms / Math.max(1, active)) * 100;
  };
  function lane(items: { span: Span; text: string; color: string }[], title: string) {
    return (
      <div className="tu-lane" aria-label={title}>
        {items.map(({ span, text, color }, i) => {
          const label = text + " · " + spanLabel(span);
          const index = segments.push(label) - 1;
          const left = scale(span.start);
          return (
            <button
              key={i}
              title={label}
              data-index={index}
              aria-pressed={false}
              aria-label={label}
              className={"tu-segment tu-" + color}
              onClick={() => pick(index)}
              onFocus={() => pick(index)}
              onMouseEnter={() => pick(index)}
              style={{ left: left + "%", width: Math.max(0, scale(span.end) - left) + "%" }}
            />
          );
        })}
      </div>
    );
  }
  const tracks = threads.map((t) => (
    <div key={t.id} className="tu-track">
      <div className="tu-row tu-between">
        <button
          className="tu-link tu-cut"
          style={{ paddingLeft: 10 * depth(t, threads) }}
          onClick={() => select(t.id)}
          title={"Focus on " + t.title}
        >
          {t.parent && threads.length > 1 ? "↳ " : ""}
          {t.title}
        </button>
        <button className="tu-link" onClick={() => open(t.id)}>
          Open ↗
        </button>
      </div>
      <div className="tu-muted tu-row">
        {[
          t.provider,
          t.status,
          t.hidden && "hidden",
          t.archived && "archived",
          time(duration(t.turns)) + " in turns",
          t.calls.length
            ? number(sumTokens(t.calls.map((c) => c.tokens)).total) + " tokens"
            : "Tokens unavailable",
        ]
          .filter(Boolean)
          .join(" · ")}
      </div>
      <div className="tu-grid">
        {lane(
          t.turns.map((span, i) => {
            const calls = t.calls.filter(
              (c) => c.source !== "aggregate" && c.end >= span.start && c.end <= span.end,
            );
            const total = sumTokens(calls.map((c) => c.tokens));
            const label = [
              "Turn " + (i + 1),
              span.model,
              span.state,
              total.total ? calls.length + " calls · " + number(total.total) + " tokens" : "",
            ]
              .filter(Boolean)
              .join(" · ");
            return { span, text: label, color: "turn" };
          }),
          "Turns",
        )}
        {lane(
          t.calls
            .filter((c) => (!separate || !c.agent) && c.source !== "aggregate")
            .map((span) => ({
              span,
              text:
                (span.agent ? span.agent + " · " : "") +
                span.model +
                " · " +
                span.action +
                " · " +
                details(span.tokens),
              color: "fresh",
            })),
          "LLM calls",
        )}
        {lane(
          t.tools.map((span) => ({
            span,
            text: span.name + " · " + span.state,
            color: span.state === "failed" ? "failed" : "read",
          })),
          "Tools",
        )}
        {runs
          .filter((r) => r.owner === t.id && r.start)
          .map((r) => (
            <div key={r.id}>
              {lane([{ span: r, text: r.name + " · " + r.status, color: "write" }], r.name)}
            </div>
          ))}
      </div>
      {separate &&
        [...new Set(t.calls.map((c) => c.agent))].filter(Boolean).map((agent) => {
          const calls = t.calls.filter((c) => c.agent === agent);
          return (
            <div key={agent} className="tu-native">
              <div className="tu-muted">
                ↳ {agent} · {calls[0].model} · {calls.length} calls ·{" "}
                {number(sumTokens(calls.map((c) => c.tokens)).total)} tokens included
              </div>
              <div className="tu-grid">
                {lane(
                  calls.map((span) => ({
                    span,
                    text: agent + " · " + span.action + " · " + details(span.tokens),
                    color: "fresh",
                  })),
                  agent!,
                )}
              </div>
            </div>
          );
        })}
    </div>
  ));
  return { start, end, elapsed, active, fold, tracks, segments };
}

function Timeline({ threads, runs, select, open }: ChartProps) {
  const [picked, pick] = useState<number | null>(null);
  const [compact, compress] = useState(true);
  const [separate, split] = useState(threads.length === 1);
  const container = useRef<HTMLDivElement>(null);
  const hasAgents = useMemo(() => threads.some((t) => t.calls.some((c) => c.agent)), [threads]);
  const chart = useMemo(
    () => buildChart({ threads, runs, select, open }, compact, separate, pick),
    [threads, runs, select, open, compact, separate],
  );
  useLayoutEffect(() => {
    if (picked == null) return;
    const bar = container.current?.querySelector('[data-index="' + picked + '"]');
    bar?.setAttribute("aria-pressed", "true");
    return () => bar?.setAttribute("aria-pressed", "false");
  }, [picked, chart]);
  if (!chart) return <p className="tu-muted">No recorded activity yet.</p>;
  const { start, end, elapsed, active, fold, tracks, segments } = chart;
  return (
    <>
      <div className="tu-row tu-between">
        <div className="tu-row tu-key">
          <span>
            <i className="tu-dot tu-fresh" />
            LLM estimate
          </span>
          <span>
            <i className="tu-dot tu-read" />
            Tools
          </span>
          <span>
            <i className="tu-dot tu-write" />
            Workflow
          </span>
          <span>
            <i className="tu-dot tu-turn" />
            Turn
          </span>
        </div>
        {hasAgents && (
          <label>
            <input
              type="checkbox"
              checked={separate}
              onChange={(e) => {
                pick(null);
                split(e.target.checked);
              }}
            />{" "}
            Separate agents
          </label>
        )}
        {elapsed > active && (
          <label>
            <input type="checkbox" checked={compact} onChange={(e) => compress(e.target.checked)} /> Hide idle
            gaps
          </label>
        )}
      </div>
      <div className="tu-axis">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <span key={f}>{fold ? "+" + time(Math.round(active * f)) : clock(start + elapsed * f)}</span>
        ))}
      </div>
      <div ref={container} className="tu-tracks">
        {tracks}
      </div>
      <div className="tu-inspect">
        <span aria-live="polite">
          {(picked !== null && segments[picked]) ||
            "Select a bar for details. Select a thread name to zoom in."}
        </span>
        {segments.length > 0 && (
          <div className="tu-step">
            <button type="button" disabled={!picked} onClick={() => pick(Math.max(0, (picked ?? 0) - 1))}>
              Previous
            </button>
            <span>
              {picked === null ? "—" : picked + 1} / {segments.length}
            </span>
            <button
              type="button"
              disabled={picked === segments.length - 1}
              onClick={() => pick((picked ?? -1) + 1)}
            >
              Next
            </button>
          </div>
        )}
      </div>
      <p className="tu-muted">
        {stamp(start)} – {stamp(end)} · {fold ? "Active time" : "Elapsed time"}
      </p>
    </>
  );
}

function Models({ calls }: { calls: Call[] }) {
  const models = byModel(calls);
  if (!models.length) return null;
  return (
    <div className="tu-scroll">
      <table>
        <thead>
          <tr>
            {["Model", "Calls", "Input", "Output", "Total"].map((label) => (
              <th key={label}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {models.map(({ model, calls, tokens: t }) => (
            <tr key={model}>
              <td>{model}</td>
              <td data-label="Calls">{calls || "—"}</td>
              <td data-label="Input">{number(t.input)}</td>
              <td data-label="Output">{number(t.output)}</td>
              <td data-label="Total">{number(t.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Entries({ threads, tools }: { threads: Thread[]; tools: boolean }) {
  const [order, sort] = useState("time");
  const [filter, search] = useState("");
  const [max, more] = useState(50);
  const categories = useMemo(() => (tools ? byTool(threads) : []), [tools, threads]);
  const rows = threads
    .flatMap((t) =>
      (tools ? t.tools : t.calls).map((item) => {
        const call = "tokens" in item ? item : undefined;
        const label =
          "name" in item
            ? item.name + " · " + item.state
            : [item.agent, item.model, item.action].filter(Boolean).join(" · ");
        return { t, item, call, label };
      }),
    )
    .filter((r) => (r.label + " " + r.t.title).toLowerCase().includes(filter.trim().toLowerCase()));
  rows.sort((a, b) =>
    order === "tokens"
      ? (b.call?.tokens.total ?? 0) - (a.call?.tokens.total ?? 0)
      : order === "duration"
        ? b.item.end - b.item.start - a.item.end + a.item.start
        : a.item.start - b.item.start,
  );
  return (
    <>
      {categories.length > 0 && (
        <div className="tu-scroll">
          <table>
            <thead>
              <tr>
                <th>Tool</th>
                <th>Runs</th>
                <th>Failed</th>
                <th>Active time</th>
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.name}>
                  <td>
                    <button className="tu-link" onClick={() => search(c.name)}>
                      {c.name}
                    </button>
                  </td>
                  <td data-label="Runs">{c.count}</td>
                  <td data-label="Failed">{c.failures}</td>
                  <td data-label="Active time">{time(c.elapsed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="tu-controls">
        <input
          type="search"
          aria-label="Filter entries"
          placeholder={tools ? "Tool or thread" : "Model, action or thread"}
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
        <select aria-label="Sort entries" value={order} onChange={(e) => sort(e.target.value)}>
          <option value="time">Chronological</option>
          {!tools && <option value="tokens">Most tokens</option>}
          <option value="duration">Longest first</option>
        </select>
      </div>
      {!rows.length && <p className="tu-muted">No matching entries.</p>}
      {rows.slice(0, max).map(({ t, item, call, label }, i) => (
        <div className="tu-entry" key={i}>
          <div className="tu-row tu-between">
            <strong>{label}</strong>
            {call && <b>{number(call.tokens.total)} tokens</b>}
          </div>
          <div className="tu-muted">
            {call?.source === "aggregate" ? "Aggregate · " + stamp(call.end) : spanLabel(item)}
            {call && call.source !== "aggregate" && " · " + call.source}
            {threads.length > 1 && " · " + t.title}
          </div>
          {call && (
            <div className="tu-row tu-breakdown">
              <span>Fresh {number(fresh(call.tokens))}</span>
              <span>Read {number(call.tokens.read)}</span>
              <span>Write {number(call.tokens.write)}</span>
              <span>Out {number(call.tokens.output)}</span>
              {call.tokens.reasoning > 0 && <span>Incl. reasoning {number(call.tokens.reasoning)}</span>}
            </div>
          )}
        </div>
      ))}
      {rows.length > max && (
        <button className="tu-link" onClick={() => more(max + 50)}>
          Show more ({rows.length - max} left)
        </button>
      )}
    </>
  );
}

function WorkflowRow({
  run,
  step,
  worker,
  select,
}: {
  run: Workflow;
  step: Workflow["steps"][number];
  worker?: Thread;
  select: ChartProps["select"];
}) {
  const [expanded, toggle] = useState(false);
  const request = useMemo(
    () =>
      run.snapshotSeq
        ? {
            threadId: run.owner,
            label: step.label,
            target: { kind: "snapshot" as const, seq: run.snapshotSeq, itemId: run.id, index: step.index },
          }
        : null,
    [run, step],
  );
  const sum = worker && sumTokens(worker.calls.map((c) => c.tokens));
  const meta = [
    step.model,
    step.status,
    step.cached && "cached",
    step.startedAt && step.finishedAt ? time(step.finishedAt - step.startedAt) : "",
    step.reportedTokens != null && number(step.reportedTokens) + " tok",
    step.providerRetryAttempts > 0 && step.providerRetryAttempts + " retries",
  ]
    .filter(Boolean)
    .join(" · ");
  const label = (
    <>
      <span className="tu-name">
        <span title={step.label}>{step.label}</span>
        {request && <Icon name="ChevronRight" />}
      </span>
      <span className="tu-muted">{meta}</span>
    </>
  );
  return (
    <div className="tu-thread">
      {request ? (
        <>
          <button className="tu-flow-row" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
            {label}
          </button>
          {expanded && <AgentInspector request={request} />}
        </>
      ) : (
        <>
          <div className="tu-flow-row">{label}</div>
          {worker && (
            <button className="tu-link" onClick={() => select(worker.id)}>
              Inspect worker {sum?.total ? "· " + details(sum) : ""}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function Workflows({ runs, threads, select }: ChartProps) {
  if (!runs.length) return <p className="tu-muted">No recorded workflows for this selection.</p>;
  return (
    <>
      {runs.map((run) => {
        const workers = threads.filter((t) => run.workers.includes(t.id));
        const total = sumTokens(workers.flatMap((t) => t.calls.map((c) => c.tokens)));
        const groups = new Map<string | null, typeof run.steps>(run.phases.map((p) => [p, []]));
        for (const step of run.steps) {
          const group = groups.get(step.phase) ?? [];
          group.push(step);
          groups.set(step.phase, group);
        }
        return (
          <section key={run.owner + run.id} className="tu-workflow">
            <div className="tu-row tu-between">
              <strong title={run.id}>{run.name}</strong>
              <span>
                {run.status} · {run.steps.length} steps
              </span>
            </div>
            <div className="tu-muted">
              {threads.find((t) => t.id === run.owner)?.title}
              {run.start > 0 && " · " + spanLabel(run)}
            </div>
            {workers.length > 0 && (
              <div>
                {workers.length} workers · {total.total ? details(total) : "No recorded tokens"}
              </div>
            )}
            {Array.from(groups, ([phase, steps]) => (
              <div key={JSON.stringify(phase)}>
                {phase && (
                  <div className="tu-phase">
                    {phase} <span>{steps.length}</span>
                  </div>
                )}
                {steps.map((step) => (
                  <WorkflowRow
                    key={step.index}
                    run={run}
                    step={step}
                    select={select}
                    worker={workers.find((w) => w.id === step.childThreadId)}
                  />
                ))}
              </div>
            ))}
          </section>
        );
      })}
    </>
  );
}

type Filter = { data: Report; selected: string; set: (id: string) => void };
export function Scope({ data, selected, set }: Filter) {
  const focus = data.threads.find((t) => t.id === selected);
  return (
    data.threads.length > 1 && (
      <div className="tu-controls tu-scope">
        <select aria-label="Thread scope" value={focus?.id ?? ""} onChange={(e) => set(e.target.value)}>
          <option value="">All threads ({data.threads.length})</option>
          {data.threads.map((t, i) => (
            <option key={t.id} value={t.id}>
              {i ? "↳ ".repeat(depth(t, data.threads)) : "Root · "}
              {t.title}
            </option>
          ))}
        </select>
        {focus && (
          <button className="tu-link" onClick={() => set("")}>
            Show all
          </button>
        )}
      </div>
    )
  );
}

export function Dashboard({ data, open, selected, set }: Filter & { open: (id: string) => void }) {
  const [view, change] = useState<View>("Overview");
  const focus = data.threads.find((t) => t.id === selected);
  const threads = useMemo(() => (focus ? [focus] : data.threads), [data, focus]);
  const runs = useMemo(
    () => (focus ? data.workflows.filter((w) => w.owner === focus.id) : data.workflows),
    [data, focus],
  );
  const summary = useMemo(
    () =>
      summarize(
        threads,
        runs.filter((w) => w.start),
      ),
    [threads, runs],
  );
  const select = (id: string) => {
    set(id);
    change("Timeline");
  };
  const notes = [...new Set([...data.notes, ...threads.flatMap((t) => t.notes)])];
  const props = { threads, runs, select, open };
  return (
    <>
      <Summary summary={summary} />
      {notes.length > 0 && <div className="tu-note">{notes.join(" ")}</div>}
      <div className="tu-tabs">
        {views.map((v) => (
          <button key={v} aria-label={v} aria-pressed={view === v} onClick={() => change(v)}>
            {v}
            {v === "Tools" && <span>{number(summary.tools.length)}</span>}
            {v === "Workflows" && <span>{runs.length}</span>}
            {v === "LLM calls" && (
              <span>
                {summary.responses.length
                  ? number(summary.responses.length) + (summary.partial ? "+" : "")
                  : "—"}
              </span>
            )}
          </button>
        ))}
      </div>
      <AnimatedHeight className="tu-content">
        <div className="tu-stack-view">
          {view === "Overview" && <Overview {...props} summary={summary} />}
          {view === "Timeline" && (
            <>
              <Timeline {...props} key={selected + ":" + data.at} />
              <Models calls={summary.calls} />
            </>
          )}
          {(view === "Tools" || view === "LLM calls") && (
            <Entries threads={threads} tools={view === "Tools"} key={view + selected} />
          )}
          {view === "Workflows" && <Workflows {...props} threads={data.threads} />}
        </div>
      </AnimatedHeight>
      <div className="tu-muted tu-foot">
        Model time is estimated. Categories can overlap. Input includes cache reads and writes.{" "}
        {summary.partial && "Aggregates contribute tokens only."}
      </div>
    </>
  );
}
