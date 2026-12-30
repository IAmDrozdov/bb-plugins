import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import type { Check, Entry, Evidence, Report, Request } from "./schema";
import { confidence, dependencies, intro, matchRequest, type Point } from "./assessment";
import { Icon } from "./components/ui/icon";
import { AiPanel } from "./ai";
import type { Strings } from "./strings";
import { checkName, progressIcon, reasonText, stateIcon, when, type Open } from "./view";
import { useWords } from "./words";

function Section({ title, tag, children }: { title: string; tag: string; children: ReactNode }) {
  return (
    <section className="dp-section">
      <h3>
        <span>{title}</span>
        <em>{tag}</em>
      </h3>
      {children}
    </section>
  );
}

function Source({ source, open }: { source: Evidence["edits"][number] | Check; open: (seq: number) => void }) {
  const t = useWords();
  const label = t.ready.mark(source.seq, when(source.at, t));
  return source.anchor === null ? (
    <small className="dp-event">{label}</small>
  ) : (
    <button
      className="dp-source"
      title={t.ready.nearest(source.seq)}
      aria-label={t.ready.toMessage(source.seq)}
      onClick={() => open(source.anchor!)}
    >
      {label}
      <Icon name="ArrowUpRight" className="size-3.5" />
    </button>
  );
}

function verdict(c: Check, t: Strings["ready"]) {
  if (c.result === "failed") return c.basis === "output" ? t.outputFailed(c.failed) : t.exitFailed;
  if (c.result === "ok") return c.basis === "output" ? t.outputPassed(c.passed) : t.exitPassed(c.passed);
  return t.unclear;
}

function pointNote(p: Point, t: Strings["ready"]): [string, string] {
  if (p.negated) {
    if (p.files.length) return ["warn", t.banFile(p.files.map((f) => f.file).join(", "))];
    if (p.step) return ["warn", t.banStep(p.step.text)];
    return ["muted", t.banUnknown];
  }
  if (p.ambiguous) return ["muted", t.ambiguous];
  if (p.step) return [p.step.status, t.point[p.step.status] + (p.step.text !== p.text ? " · " + p.step.text : "")];
  if (p.files.length) return ["muted", ""];
  return ["muted", t.noLink];
}

function Asked({
  request,
  label,
  points,
  plan,
  facts,
  open,
}: {
  request: Request;
  label: string;
  points: boolean;
  plan: Entry["plan"];
  facts: Evidence;
  open: (seq: number) => void;
}) {
  const words = useWords();
  const t = words.ready;
  const match = points ? matchRequest(request.text, plan, facts) : null;
  const head = intro(request.text) || request.text;
  return (
    <div className="dp-asked">
      <button className="dp-quote" title={words.openMessage} onClick={() => open(request.seq)}>
        <span>
          <small>
            {label} · {when(request.at, words)}
            {request.by === "parent" && t.fromParent}
            {request.queued && t.queued}
          </small>
          <span className="dp-clamp">{head}</span>
        </span>
        <Icon name="ArrowUpRight" className="size-4" />
      </button>
      {match && match.points.length > 0 && (
        <ul className="dp-points">
          {match.points.map((p, i) => {
            const [tone, note] = pointNote(p, t);
            const same = match.points.length === 1 && p.text.trim() === head.trim();
            return (
              <li key={i}>
                {!same && (
                  <div>
                    {p.negated && <b className="dp-pill">{t.ban}</b>}
                    {p.text}
                  </div>
                )}
                {note && <small data-tone={tone}>{note}</small>}
                {!p.negated &&
                  p.files.map((file, j) => (
                    <small key={j}>{t.edited(t.kinds[file.kind], file.file, file.seq)}</small>
                  ))}
              </li>
            );
          })}
        </ul>
      )}
      {match && match.more > 0 && <small>{t.more(match.more)}</small>}
      {request.cut && <small>{t.cut}</small>}
    </div>
  );
}

function Proof({ facts, row, open }: { facts: Evidence; row: Entry; open: (seq: number) => void }) {
  const words = useWords();
  const t = words.ready;
  const { initial, requests, reply, checks, edits } = facts;
  const latest = requests[0] ?? initial;
  const [all, setAll] = useState(false);
  const questions = facts.questions ?? (row.questions.length ? { titles: row.questions, seq: row.questionsSeq, at: 0 } : null);
  const done = row.plan.filter((s) => s.status === "completed").length;
  const top = checks[0];
  const fresh = (c: Check) => c.result === "ok" && !c.afterEdit && !c.afterCommand && !(latest && c.seq < latest.seq);
  const summary = !checks.length
    ? t.summary.none
    : fresh(top)
      ? t.summary.fresh
      : top.result === "failed"
        ? t.summary.failed
        : top.afterEdit
          ? t.summary.edited
          : top.afterCommand
            ? t.summary.commands
            : latest && top.seq < latest.seq
              ? t.summary.before
              : t.summary.unclear;
  return (
    <>
      <Section title={t.request} tag={t.tags.messages}>
        {initial ? (
          <Asked
            request={initial}
            label={t.task}
            points
            plan={row.plan}
            facts={facts}
            open={open}
          />
        ) : (
          <small>{t.noTask}</small>
        )}
        {requests.map((r, i) => (
          <Asked
            key={r.seq}
            request={r}
            label={i === 0 ? t.latest : t.followUp}
            points={i === 0}
            plan={row.plan}
            facts={facts}
            open={open}
          />
        ))}
        {!requests.length && !facts.scanned.complete && (
          <small>{t.scanned(facts.scanned.count)}</small>
        )}
      </Section>
      <Section title={t.words} tag={t.tags.agent}>
        {questions && (
          <button
            className="dp-quote dp-ask"
            disabled={questions.seq === null}
            title={t.openQuestions}
            onClick={() => questions.seq !== null && open(questions.seq)}
          >
            <span>
              <small>{t.waiting(questions.titles.length)}</small>
              {questions.titles.map((title, i) => (
                <span key={i} className="dp-line">
                  {title}
                </span>
              ))}
            </span>
            <Icon name="ArrowUpRight" className="size-4" />
          </button>
        )}
        {row.plan.length > 0 && (
          <div className="dp-plan">
            <small>{t.marked(row.planOld && row.planAt ? when(row.planAt, words) : "", done, row.plan.length)}</small>
            <ol>
              {row.plan.map((step, i) => (
                <li key={i} data-status={step.status}>
                  <Icon name={progressIcon[step.status]} className="size-3.5" />
                  <span className="sr-only">{words.steps[step.status]}</span>
                  {step.text}
                </li>
              ))}
            </ol>
          </div>
        )}
        {reply && (
          <button className="dp-quote dp-reply" title={t.openReply} onClick={() => open(reply.seq)}>
            <span>
              <small>
                {t.reply(when(reply.at, words))}
                {reply.notice && t.after[reply.notice]}
              </small>
              <span className="dp-clamp">{reply.text || t.noText}</span>
            </span>
            <Icon name="ArrowUpRight" className="size-4" />
          </button>
        )}
        {!questions && !row.plan.length && !reply && <small>{t.silent}</small>}
      </Section>
      <Section title={t.log} tag={t.tags.log}>
        <p className="dp-summary">{summary}</p>
        {checks.slice(0, all ? checks.length : 3).map((c) => (
          <div className="dp-record" key={c.seq + c.label + c.name}>
            <div>
              <span data-result={c.result}>
                {checkName(c, words)} · {verdict(c, t)}
                {c.code !== null && c.code !== 0 && t.code(c.code)}
              </span>
              {c.piped && c.basis !== "exit" && <small>{t.piped}</small>}
              {c.part && <small>{t.part}</small>}
              {c.nested && <small>{t.subagentRun}</small>}
              {c.afterEdit && <small className="dp-warn">{t.editedAfter}</small>}
              {!c.afterEdit && c.afterCommand && <small className="dp-warn">{t.commandsAfter}</small>}
              {latest && c.seq < latest.seq && <small>{t.beforeRequest}</small>}
            </div>
            <Source source={c} open={open} />
          </div>
        ))}
        {edits.slice(0, all ? edits.length : 3).map((edit, i) => (
          <div className="dp-record" key={i}>
            <div>
              <span>
                {t.kinds[edit.kind]} · {edit.file || t.file}
              </span>
              {edit.failed && <small className="dp-warn">{t.editFailed}</small>}
              {edit.nested && <small>{t.subagentEdit}</small>}
              {latest && edit.seq < latest.seq && <small>{t.beforeRequest}</small>}
            </div>
            <Source source={edit} open={open} />
          </div>
        ))}
        {(edits.length > 3 || checks.length > 3) && (
          <button className="dp-source" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? t.less : t.all(edits.length + checks.length)}
          </button>
        )}
        {facts.from && (
          <small>{t.from(facts.from.seq, when(facts.from.at, words))}</small>
        )}
        {!facts.from && facts.limited && <small>{t.limited}</small>}
      </Section>
    </>
  );
}

export function Readiness({
  data,
  row,
  rows,
  choose,
  open,
  revision,
  failed,
}: {
  data: Report;
  row: Entry;
  rows: { row: Entry; depth: number }[];
  choose: (id: string) => void;
  open: Open;
  revision: number;
  failed: boolean;
}) {
  const words = useWords();
  const t = words.ready;
  const rpc = useRpc<typeof rpcContract>();
  const [facts, setFacts] = useState<Evidence>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const seen = useRef(revision);
  // Only the branch on screen needs a deeper read; the server reuses it for ten seconds.
  useEffect(() => {
    let current = true;
    const force = seen.current !== revision;
    seen.current = revision;
    setBusy(true);
    rpc
      .call("evidence", { threadId: row.id, force })
      .then(
        (result) => {
          if (current && result.id === row.id) {
            setFacts(result);
            setError(false);
          }
        },
        () => {
          if (current) setError(true);
        },
      )
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [rpc, row.id, row.last, row.state, revision]);
  const { related, rest, children } = dependencies(row, data);
  const jump = (seq: number) => open(row.id, seq);
  const forecast = failed ? words.forecast.stale : confidence(row, data, data.at, words);
  return (
    <div className="dp-ready">
      {rows.length > 1 && (
        <select aria-label={t.thread} value={row.id} onChange={(e) => choose(e.target.value)}>
          {rows.map(({ row: r, depth }) => (
            <option key={r.id} value={r.id}>
              {" ".repeat(Math.min(depth, 4) * 2) + r.title + " · " + words.states[r.state]}
            </option>
          ))}
        </select>
      )}
      <Section title={t.status} tag="bb">
        <button className="dp-status" data-state={row.state} title={t.open} onClick={() => open(row.id)}>
          <span>
            <b>
              <Icon name={stateIcon[row.state]} className="size-3.5" />
              {row.stale ? words.stale : words.states[row.state]}
            </b>
            {row.reason && row.reason !== "running" && <span>{reasonText(row, words)}</span>}
            <small>
              {row.start ? words.turn(when(row.start, words), row.end ? when(row.end, words) : "") : t.noStart}
              {t.event(when(row.last, words))}
              {row.turnBy === "notice" && t.byNotice}
            </small>
          </span>
          <Icon name="ArrowUpRight" className="size-4" />
        </button>
      </Section>
      {busy && !facts && <div role="status">{t.comparing}</div>}
      {error && <div role="alert">{t.failed}</div>}
      {facts?.incomplete && <div role="alert">{t.incomplete}</div>}
      {facts && <Proof row={row} open={jump} facts={facts} />}
      <Section title={t.forecast} tag={t.tags.estimate}>
        <p className="dp-summary">{forecast}</p>
        <AiPanel row={row} readiness />
      </Section>
      {(related.length > 0 || rest.length > 0 || children.length > 0) && (
        <Section title={t.related} tag="bb">
          {related.map((r) => (
            <button className="dp-edge" key={r.id} onClick={() => choose(r.id)}>
              <span>
                {row.waitingFor.includes(r.id) ? t.waitsFor : r.waitingFor.includes(row.id) ? t.waitsForThis : ""}
                {r.title}
              </span>
              <small>{r.stale ? words.stale : words.states[r.state]}</small>
              <Icon name="ChevronRight" className="size-3.5" />
            </button>
          ))}
          {rest.map((id) => (
            <button className="dp-source" key={id} onClick={() => open(id)}>
              {t.outside(id)}
            </button>
          ))}
          {children.length > 0 && (
            <small>{t.children(children.length)}</small>
          )}
        </Section>
      )}
      {facts && (
        <small className="dp-foot">{t.foot(when(facts.at, words))}</small>
      )}
    </div>
  );
}
