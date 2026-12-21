import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import type { Check, Entry, Evidence, Report, Request } from "./schema";
import { confidence, dependencies, intro, matchRequest, type Point } from "./assessment";
import { Icon } from "./components/ui/icon";
import { AiPanel } from "./ai";
import { labels, progressIcon, stepNames, when, type Open } from "./view";

const kind = { add: "Добавлен", update: "Изменён", delete: "Удалён" };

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
  const label = "№" + source.seq + " · " + when(source.at);
  return source.anchor === null ? (
    <small className="dp-event">{label}</small>
  ) : (
    <button
      className="dp-source"
      title={"Событие №" + source.seq + ". Открыть ближайшее сообщение перед ним"}
      aria-label={"К сообщению перед событием №" + source.seq}
      onClick={() => open(source.anchor!)}
    >
      {label}
      <Icon name="ArrowUpRight" className="size-3.5" />
    </button>
  );
}

function verdict(c: Check) {
  if (c.result === "failed")
    return c.basis === "output" ? "по выводу есть падения" + (c.failed ? " · " + c.failed : "") : "команда завершилась с ошибкой";
  if (c.result === "ok") {
    if (c.basis === "output") return "по выводу пройдено" + (c.passed ? " " + c.passed : "");
    return "команда завершилась без ошибки" + (c.passed ? " · по выводу пройдено " + c.passed : "");
  }
  return "исход неясен";
}

function pointNote(p: Point): [string, string] {
  if (p.negated) {
    if (p.files.length) return ["warn", "Изменён " + p.files.map((f) => f.file).join(", ") + ". Проверь, не нарушен ли запрет"];
    if (p.step) return ["warn", "Похожий шаг в плане · " + p.step.text + ". Проверь, не нарушен ли запрет"];
    return ["muted", "Запрет. Соблюдение по журналу не проверить"];
  }
  if (p.ambiguous) return ["muted", "Похоже на несколько шагов плана. Связь не указана"];
  if (p.step) {
    const label = {
      completed: "Агент отметил шаг выполненным",
      active: "Агент сейчас на этом шаге",
      pending: "Шаг в плане агента",
      failed: "Агент отметил ошибку шага",
    }[p.step.status];
    return [p.step.status, label + (p.step.text !== p.text ? " · " + p.step.text : "")];
  }
  if (p.files.length) return ["muted", ""];
  return ["muted", "Прямой связи с планом и правками нет"];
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
  const match = points ? matchRequest(request.text, plan, facts) : null;
  const head = intro(request.text) || request.text;
  return (
    <div className="dp-asked">
      <button className="dp-quote" title="Открыть это сообщение" onClick={() => open(request.seq)}>
        <span>
          <small>
            {label} · {when(request.at)}
            {request.by === "parent" ? " · от родительского треда" : ""}
            {request.queued ? " · ещё в очереди" : ""}
          </small>
          <span className="dp-clamp">{head}</span>
        </span>
        <Icon name="ArrowUpRight" className="size-4" />
      </button>
      {match && match.points.length > 0 && (
        <ul className="dp-points">
          {match.points.map((p, i) => {
            const [tone, note] = pointNote(p);
            const same = match.points.length === 1 && p.text.trim() === head.trim();
            return (
              <li key={i}>
                {!same && (
                  <div>
                    {p.negated && <b className="dp-pill">Запрет</b>}
                    {p.text}
                  </div>
                )}
                {note && <small data-tone={tone}>{note}</small>}
                {!p.negated &&
                  p.files.map((file, j) => (
                    <small key={j}>
                      {kind[file.kind]} {file.file} · №{file.seq}
                    </small>
                  ))}
              </li>
            );
          })}
        </ul>
      )}
      {match && match.more > 0 && <small>Ещё пунктов · {match.more}. Они в самом сообщении.</small>}
      {request.cut && <small>Разобрано начало запроса: первые 6000 знаков.</small>}
    </div>
  );
}

function Proof({ facts, row, open }: { facts: Evidence; row: Entry; open: (seq: number) => void }) {
  const { initial, requests, reply, checks, edits } = facts;
  const latest = requests[0] ?? initial;
  const [all, setAll] = useState(false);
  const questions = facts.questions ?? (row.questions.length ? { titles: row.questions, seq: row.questionsSeq, at: 0 } : null);
  const done = row.plan.filter((s) => s.status === "completed").length;
  const top = checks[0];
  const fresh = (c: Check) => c.result === "ok" && !c.afterEdit && !c.afterCommand && !(latest && c.seq < latest.seq);
  const summary = !checks.length
    ? "В прочитанных событиях нет распознанных проверок."
    : fresh(top)
      ? "Последняя проверка прошла после всех правок и после последнего запроса."
      : top.result === "failed"
        ? "Последняя проверка завершилась с ошибкой."
        : top.afterEdit
          ? "После последней проверки были правки."
          : top.afterCommand
            ? "После последней проверки выполнялись команды, которые могли менять файлы."
            : latest && top.seq < latest.seq
              ? "Последняя проверка была до последнего запроса."
              : "Исход последней проверки неясен.";
  return (
    <>
      <Section title="Запрос" tag="сообщения">
        {initial ? (
          <Asked
            request={initial}
            label="Исходное задание"
            points
            plan={row.plan}
            facts={facts}
            open={open}
          />
        ) : (
          <small>Исходное задание не найдено в первых запросах треда.</small>
        )}
        {requests.map((r, i) => (
          <Asked
            key={r.seq}
            request={r}
            label={i === 0 ? "Последнее уточнение" : "Уточнение"}
            points={i === 0}
            plan={row.plan}
            facts={facts}
            open={open}
          />
        ))}
        {!requests.length && !facts.scanned.complete && (
          <small>
            Уточнений нет среди последних {facts.scanned.count} запросов к треду. Более ранние не просматривались.
          </small>
        )}
      </Section>
      <Section title="Слова агента" tag="агент">
        {questions && (
          <button
            className="dp-quote dp-ask"
            disabled={questions.seq === null}
            title="Открыть сообщение с вопросами"
            onClick={() => questions.seq !== null && open(questions.seq)}
          >
            <span>
              <small>Ждёт ответа · вопросов {questions.titles.length || "в форме"}</small>
              {questions.titles.map((t, i) => (
                <span key={i} className="dp-line">
                  {t}
                </span>
              ))}
            </span>
            <Icon name="ArrowUpRight" className="size-4" />
          </button>
        )}
        {row.plan.length > 0 && (
          <div className="dp-plan">
            <small>
              {row.planOld && row.planAt ? "План из хода от " + when(row.planAt) : "План"} · отмечено {done} из{" "}
              {row.plan.length}
            </small>
            <ol>
              {row.plan.map((step, i) => (
                <li key={i} data-status={step.status}>
                  <Icon name={progressIcon[step.status]} className="size-3.5" />
                  <span className="sr-only">{stepNames[step.status]}</span>
                  {step.text}
                </li>
              ))}
            </ol>
          </div>
        )}
        {reply && (
          <button className="dp-quote dp-reply" title="Открыть ответ агента" onClick={() => open(reply.seq)}>
            <span>
              <small>
                Последний ответ · {when(reply.at)}
                {reply.after === "notice" ? " · после " + reply.notice : ""}
              </small>
              <span className="dp-clamp">{reply.text || "Ответ без текста вне блоков кода"}</span>
            </span>
            <Icon name="ArrowUpRight" className="size-4" />
          </button>
        )}
        {!questions && !row.plan.length && !reply && <small>Агент ещё ничего не сообщил.</small>}
      </Section>
      <Section title="Факты журнала" tag="журнал">
        <p className="dp-summary">{summary}</p>
        {checks.slice(0, all ? checks.length : 3).map((c) => (
          <div className="dp-record" key={c.seq + c.name}>
            <div>
              <span data-result={c.result}>
                {c.name} · {verdict(c)}
                {c.code !== null && c.code !== 0 && " (код " + c.code + ")"}
              </span>
              {c.piped && c.basis !== "exit" && <small>Код выхода относится к другой части команды</small>}
              {c.part && <small>Запущена часть тестов</small>}
              {c.nested && <small>Запуск субагента</small>}
              {c.afterEdit && <small className="dp-warn">После проверки были правки</small>}
              {!c.afterEdit && c.afterCommand && <small className="dp-warn">После проверки выполнялись команды</small>}
              {latest && c.seq < latest.seq && <small>До последнего запроса</small>}
            </div>
            <Source source={c} open={open} />
          </div>
        ))}
        {edits.slice(0, all ? edits.length : 3).map((edit, i) => (
          <div className="dp-record" key={i}>
            <div>
              <span>
                {kind[edit.kind]} · {edit.file}
              </span>
              {edit.failed && <small className="dp-warn">Правка завершилась с ошибкой</small>}
              {edit.nested && <small>Правка субагента</small>}
              {latest && edit.seq < latest.seq && <small>До последнего запроса</small>}
            </div>
            <Source source={edit} open={open} />
          </div>
        ))}
        {(edits.length > 3 || checks.length > 3) && (
          <button className="dp-source" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Свернуть" : "Все записи · " + (edits.length + checks.length)}
          </button>
        )}
        {facts.from && (
          <small>
            Прочитаны события с №{facts.from.seq} ({when(facts.from.at)}). Более ранние проверки и правки здесь не видны.
          </small>
        )}
        {!facts.from && facts.limited && <small>Показаны последние 8 проверок и 12 файлов.</small>}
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
  const [label, icon] = labels[row.state];
  const jump = (seq: number) => open(row.id, seq);
  const forecast = failed ? "Нет свежих данных для прогноза." : confidence(row, data, data.at);
  return (
    <div className="dp-ready">
      {rows.length > 1 && (
        <select aria-label="Тред для разбора" value={row.id} onChange={(e) => choose(e.target.value)}>
          {rows.map(({ row: r, depth }) => (
            <option key={r.id} value={r.id}>
              {" ".repeat(Math.min(depth, 4) * 2) + r.title + " · " + labels[r.state][0]}
            </option>
          ))}
        </select>
      )}
      <Section title="Статус хода" tag="bb">
        <button className="dp-status" data-state={row.state} title="Открыть тред" onClick={() => open(row.id)}>
          <span>
            <b>
              <Icon name={icon} className="size-3.5" />
              {row.stale ? "Данные устарели" : label}
            </b>
            {row.reason && row.reason !== "Выполняется" && <span>{row.reason}</span>}
            <small>
              {row.start ? "Ход с " + when(row.start) : "Начало хода не прочитано"}
              {row.end ? " до " + when(row.end) : ""}
              {" · событие " + when(row.last)}
              {row.turnBy === "notice" ? " · ход начат уведомлением" : ""}
            </small>
          </span>
          <Icon name="ArrowUpRight" className="size-4" />
        </button>
      </Section>
      {busy && !facts && <div role="status">Сверяю запрос с журналом…</div>}
      {error && <div role="alert">Разбор не обновился. Нажми «Обновить», чтобы повторить.</div>}
      {facts?.incomplete && <div role="alert">Часть сообщений не прочиталась. Разбор может быть неполным.</div>}
      {facts && <Proof row={row} open={jump} facts={facts} />}
      <Section title="Прогноз" tag="оценка">
        <p className="dp-summary">{forecast}</p>
        <AiPanel row={row} readiness />
      </Section>
      {(related.length > 0 || rest.length > 0 || children.length > 0) && (
        <Section title="Связанные треды" tag="bb">
          {related.map((r) => (
            <button className="dp-edge" key={r.id} onClick={() => choose(r.id)}>
              <span>
                {row.waitingFor.includes(r.id) ? "Ждём · " : r.waitingFor.includes(row.id) ? "Ждёт этот тред · " : ""}
                {r.title}
              </span>
              <small>{r.stale ? "Данные устарели" : labels[r.state][0]}</small>
              <Icon name="ChevronRight" className="size-3.5" />
            </button>
          ))}
          {rest.map((id) => (
            <button className="dp-source" key={id} onClick={() => open(id)}>
              Ожидание треда вне сводки · {id}
            </button>
          ))}
          {children.length > 0 && (
            <small>
              Прямых дочерних веток · {children.length}. Ожидание отмечено только при явной команде.
            </small>
          )}
        </Section>
      )}
      {facts && (
        <small className="dp-foot">
          Журнал на {when(facts.at)}. Совпадения по словам и именам файлов только подсказывают связь. Стрелка у события
          ведёт к ближайшему сообщению перед ним.
        </small>
      )}
    </div>
  );
}
