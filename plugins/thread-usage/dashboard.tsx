import { useMemo, useState } from "react";
import { byModel, byTool, duration, sumTokens, summarize, union } from "./metrics";
import type { Call, Report, Span, Thread, Tokens, Workflow } from "./schema";

type View = "Timeline" | "LLM calls" | "Tools" | "Workflows";
const views: View[] = ["Timeline", "LLM calls", "Tools", "Workflows"];
const fmt = new Intl.NumberFormat("en-US");
const number = (n: number) => fmt.format(n);
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour12: false });
const stamp = (at: number) =>
  new Date(at).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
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

function TokenBar({ tokens: t }: { tokens: Tokens }) {
  const values = [
    ["Fresh input", fresh(t), "fresh"],
    ["Cache read", t.read, "read"],
    ["Cache write", t.write, "write"],
    ["Output", t.output, "out"],
  ] as const;
  if (!t.total) return <p className="tu-muted">No token data available.</p>;
  return (
    <div>
      <div className="tu-bar">
        {values.map(([label, count, color]) => (
          <i
            key={label}
            className={"tu-" + color}
            title={label + " · " + number(count)}
            style={{ width: (100 * count) / t.total + "%" }}
          />
        ))}
      </div>
      <div className="tu-row tu-key">
        {values.map(([label, count, color]) => (
          <span key={label}>
            <i className={"tu-dot tu-" + color} />
            {label} <b>{number(count)}</b>
          </span>
        ))}
        {t.reasoning > 0 && (
          <span>
            Reasoning in output <b>{number(t.reasoning)}</b>
          </span>
        )}
      </div>
    </div>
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
function Timeline({ threads, runs, select, open }: ChartProps) {
  const [picked, pick] = useState<number | null>(null);
  // Tiny spans can share a pixel. Step through them in lane order on touch.
  const segments: string[] = [];
  const [compact, compress] = useState(true);
  const all = [
    ...threads.flatMap((t) => [...t.turns, ...t.tools, ...t.calls.filter((c) => c.source !== "aggregate")]),
    ...runs.filter((w) => w.start),
  ];
  const spans = union(all);
  const start = spans[0]?.start,
    end = spans.at(-1)?.end;
  if (!start || !end) return <p className="tu-muted">No recorded activity yet.</p>;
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
              aria-pressed={picked === index}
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
        {elapsed > active && (
          <label>
            <input type="checkbox" checked={compact} onChange={(e) => compress(e.target.checked)} /> Hide
            idle gaps
          </label>
        )}
      </div>
      <div className="tu-axis">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <span key={f}>{fold ? "+" + time(Math.round(active * f)) : clock(start + elapsed * f)}</span>
        ))}
      </div>
      {threads.map((t) => (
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
              time(duration(t.turns)),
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
                .filter((c) => !c.agent && c.source !== "aggregate")
                .map((span) => ({
                  span,
                  text: span.model + " · " + span.action + " · " + details(span.tokens),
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
          {[...new Set(t.calls.map((c) => c.agent))].filter(Boolean).map((agent) => {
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
      ))}
      <div className="tu-inspect">
        <span aria-live="polite">
          {(picked !== null && segments[picked]) || "Select a bar for details. Select a thread name to zoom in."}
        </span>
        {segments.length > 0 && (
          <div className="tu-step">
            <button type="button" disabled={!picked} onClick={() => pick(Math.max(0, (picked ?? 0) - 1))}>Previous</button>
            <span>{picked === null ? "—" : picked + 1} / {segments.length}</span>
            <button type="button" disabled={picked === segments.length - 1} onClick={() => pick((picked ?? -1) + 1)}>Next</button>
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

function Workflows({ runs, threads, select }: ChartProps) {
  if (!runs.length) return <p className="tu-muted">No recorded workflows for this selection.</p>;
  return (
    <>
      {runs.map((run) => {
        const workers = threads.filter((t) => run.workers.includes(t.id));
        const total = sumTokens(workers.flatMap((t) => t.calls.map((c) => c.tokens)));
        return (
          <div key={run.owner + run.id} className="tu-workflow">
            <div className="tu-row tu-between">
              <strong>{run.name}</strong>
              <span>{run.status}</span>
            </div>
            <div className="tu-muted">
              {threads.find((t) => t.id === run.owner)?.title} · {run.id}
            </div>
            {run.start > 0 && <div>{spanLabel(run)}</div>}
            <div>
              {run.steps.length} steps{" "}
              {workers.length > 0 &&
                "· " +
                  workers.length +
                  " workers · " +
                  (total.total ? details(total) : "No recorded tokens")}
            </div>
            {run.phases.length > 0 && <div className="tu-muted">{run.phases.join(" → ")}</div>}
            {run.steps.map((s, i) => {
              const worker = workers.find((t) => t.id === s.childThreadId);
              const sum = worker && sumTokens(worker.calls.map((c) => c.tokens));
              return (
                <div className="tu-entry" key={i}>
                  <div>
                    {s.index + 1}. {s.phase && s.phase + " · "}
                    {s.label}
                  </div>
                  <div className="tu-muted">
                    {s.model} · {s.status}
                    {s.cached && " · cached"}
                    {s.startedAt && s.finishedAt ? " · " + time(s.finishedAt - s.startedAt) : ""}
                    {s.reportedTokens != null && " · " + number(s.reportedTokens) + " reported tokens"}
                    {s.providerRetryAttempts > 0 && " · " + s.providerRetryAttempts + " retries"}
                  </div>
                  {worker && (
                    <button className="tu-link" onClick={() => select(worker.id)}>
                      Inspect worker {sum?.total ? "· " + number(sum.total) + " tokens" : ""}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
    </>
  );
}

export function Dashboard({ data, open }: { data: Report; open: (id: string) => void }) {
  const [selected, set] = useState("");
  const [view, change] = useState<View>("Timeline");
  const focus = data.threads.find((t) => t.id === selected);
  const threads = focus ? [focus] : data.threads;
  const runs = focus ? data.workflows.filter((w) => w.owner === focus.id) : data.workflows;
  const summary = useMemo(
    () =>
      summarize(
        threads,
        runs.filter((w) => w.start),
      ),
    [data, focus],
  );
  const select = (id: string) => {
    set(id);
    change("Timeline");
  };
  const notes = [...new Set([...data.notes, ...threads.flatMap((t) => t.notes)])];
  const props = { threads, runs, select, open };
  return (
    <>
      {data.threads.length > 1 && (
        <div className="tu-controls">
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
      )}
      <div className="tu-stats">
        {[
          ["Total tokens", summary.tokens.total ? number(summary.tokens.total) : "—"],
          [
            "LLM calls",
            summary.partial
              ? summary.responses.length
                ? summary.responses.length + "+"
                : "—"
              : summary.responses.length || "—",
          ],
          ["Active time", time(summary.active)],
          ["Elapsed", time(summary.end - summary.start)],
        ].map(([label, value]) => (
          <div key={label}>
            <div className="tu-muted">{label}</div>
            <b>{value}</b>
          </div>
        ))}
      </div>
      <TokenBar tokens={summary.tokens} />
      <div className="tu-row tu-key">
        <span>
          LLM ≈ <b>{summary.responses.length ? time(summary.llm) : "—"}</b>
        </span>
        <span>
          Tools <b>{time(summary.toolTime)}</b>
        </span>
        <span>
          Workflows <b>{time(summary.workflowTime)}</b>
        </span>
        <span>
          Idle <b>{time(summary.idle)}</b>
        </span>
      </div>
      {notes.length > 0 && <div className="tu-note">{notes.join(" ")}</div>}
      <div className="tu-tabs">
        {views.map((v, i) => (
          <button key={v} aria-pressed={view === v} onClick={() => change(v)}>
            {v}
            {i > 1 && <span>{i === 2 ? summary.tools.length : runs.length}</span>}
          </button>
        ))}
      </div>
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
      <div className="tu-muted tu-foot">
        LLM time is estimated from event timestamps. Parallel activity counts once in active time.
        Categories can overlap. Input includes cache reads and writes.{" "}
        {summary.partial && "Aggregates contribute tokens only."}
      </div>
    </>
  );
}
