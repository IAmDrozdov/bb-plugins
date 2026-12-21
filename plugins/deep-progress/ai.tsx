import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { Advice } from "./advisor";
import { canEstimate, stamp, timeLeft } from "./ai-forecast";
import type { Entry } from "./schema";
import type { rpcContract } from "./server";
import { AnimatedHeight } from "./motion";
import "./ai.css";

const errors = {
  busy: "Уже идут две оценки. Повтори чуть позже.",
  changed: "Состояние треда изменилось. Обнови данные.",
  missing: "На сервере bb не найден Claude Code.",
  timeout: "Claude не успел ответить. Попробуй ещё раз.",
  invalid: "Не удалось разобрать ответ Claude. Попробуй ещё раз.",
  failed: "Claude не ответил. Проверь вход в Claude Code и доступный лимит.",
};

type Review = {
  turn: string;
  stamp: string;
  busy: boolean;
  advice?: Advice;
  error?: string;
};

function turn(row: Entry) {
  return JSON.stringify([row.id, row.start, row.state]);
}

export const AiTime = createContext<number | null>(null);

const Context = createContext<{
  get: (row: Entry) => Review | undefined;
  request: (row: Entry) => void;
  refresh: (row: Entry) => void;
  auto: string | null;
  toggle: (value: string | null) => void;
  clear: (row: Entry) => void;
} | null>(null);

export function Advisor({ target, children }: { target: string | null; children: ReactNode }) {
  const rpc = useRpc<typeof rpcContract>();
  const [reviews, setReviews] = useState(new Map<string, Review>());
  const [auto, toggle] = useState<string | null>(null);
  const pending = useRef(new Set<string>());
  const next = useRef(0);
  useEffect(() => {
    setReviews((old) => (old.size ? new Map() : old));
    toggle(null);
  }, [target]);
  function get(row: Entry) {
    const review = reviews.get(row.id);
    return review?.turn === turn(row) ? review : undefined;
  }
  function clear(row: Entry) {
    if (auto === turn(row)) toggle(null);
    setReviews((previous) => {
      const copy = new Map(previous);
      copy.delete(row.id);
      return copy;
    });
  }
  async function request(row: Entry) {
    const key = turn(row);
    if (!target || document.hidden || row.stale || pending.current.has(key)) return;
    pending.current.add(key);
    const review = { turn: key, stamp: stamp(row), busy: true, advice: get(row)?.advice };
    setReviews((previous) => new Map(previous).set(row.id, review));
    let result: Review;
    try {
      const response = await rpc.call("advise", {
        threadId: row.id,
        start: row.start,
        working: row.state === "working",
      });
      result =
        "advice" in response
          ? { ...review, busy: false, advice: response.advice }
          : { ...review, busy: false, error: errors[response.error] };
    } catch {
      result = { ...review, busy: false, error: "Нет связи с плагином. Повтори запрос." };
    } finally {
      pending.current.delete(key);
      next.current = Date.now() + 120_000;
    }
    if (result.error) toggle((current) => (current === key ? null : current));
    setReviews((previous) =>
      previous.get(row.id) === review ? new Map(previous).set(row.id, result) : previous,
    );
  }
  function refresh(row: Entry) {
    if (Date.now() >= next.current) void request(row);
  }
  return (
    <Context.Provider value={{ get, request, refresh, auto, toggle, clear }}>{children}</Context.Provider>
  );
}

function useReview(row: Entry) {
  const context = useContext(Context)!;
  const now = useContext(AiTime);
  const review = context.get(row);
  const advice = review?.advice;
  const enabled = now !== null && !row.stale && !row.deferred && row.state !== "unknown";
  const active = enabled && canEstimate(row);
  const left = active && advice ? timeLeft(advice, now) : null;
  return { ...context, review, advice, enabled, active, left, now };
}

export function AiShortcut({ row, expand }: { row: Entry; expand: () => void }) {
  const { review, active, left, advice } = useReview(row);
  if (!active) return null;
  return (
    <button className="dp-ai-link" onClick={expand}>
      {review?.busy ? "AI оценивает…" : left ? `AI · ${left}` : advice ? "Оценка AI" : "Оценить с AI"}
    </button>
  );
}

export function AiPanel({ row, readiness = false }: { row: Entry; readiness?: boolean }) {
  const { review, advice, enabled, active, left, auto, toggle, request, refresh, clear, now } =
    useReview(row);
  const key = turn(row);
  const changed = review && review.stamp !== stamp(row);
  useEffect(() => {
    if (auto === key && active && changed && !review?.busy && !review?.error) refresh(row);
  }, [auto, key, active, changed, review, refresh, row, now]);
  if (!enabled || (!readiness && (row.state !== "working" || row.estimate))) return null;
  return (
    <div className="dp-ai">
      <AnimatedHeight>
        <div aria-live="polite">
          {advice && (
            <>
              <div className="dp-ai-title">
                <strong>
                  {left
                    ? `Осталось ${left}`
                    : active
                      ? advice.range
                        ? "Оценка устарела"
                        : "Срок пока неизвестен"
                      : "Разбор готовности"}
                </strong>
                <span>AI · {advice.confidence === "medium" ? "средняя" : "низкая"} уверенность</span>
                <time>
                  {new Date(advice.at).toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" })}
                </time>
              </div>
              <div>{advice.assessment}</div>
              {advice.steps.map((step, index) => (
                <div className="dp-ai-step" key={index}>
                  <span>{{ done: "Сделано", current: "Сейчас", next: "Далее" }[step.status]}</span>
                  {step.text}
                </div>
              ))}
              {advice.limited && <small>AI видел только часть данных.</small>}
              {changed && <small>После оценки появились новые данные.</small>}
            </>
          )}
          {review?.error && <div role="alert">{review.error}</div>}
        </div>
      </AnimatedHeight>
      <div className="dp-ai-actions">
        <button className="dp-ai-link" onClick={() => request(row)} disabled={review?.busy}>
          {review?.busy
            ? "Claude оценивает…"
            : advice
              ? "Обновить оценку"
              : active
                ? "Оценить с Claude"
                : "Разобрать с Claude"}
        </button>
        {active && advice && (
          <label>
            <input
              type="checkbox"
              checked={auto === key}
              disabled={review?.busy}
              onChange={(e) => toggle(e.target.checked ? key : null)}
            />
            Авто · раз в 2 мин при изменениях
          </label>
        )}
        {review && !review.busy && <button onClick={() => clear(row)}>Убрать</button>}
      </div>
      {!advice && (
        <small>Claude получит фрагменты задания, ответа и сводку действий. Запрос расходует лимит.</small>
      )}
    </div>
  );
}
