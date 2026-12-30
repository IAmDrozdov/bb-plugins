import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { Advice } from "./advisor";
import { canEstimate, PAUSE_MS, stamp, timeLeft } from "./ai-forecast";
import type { Entry } from "./schema";
import type { rpcContract } from "./server";
import { AnimatedHeight } from "./motion";
import type { Strings } from "./strings";
import { clock } from "./view";
import { useWords } from "./words";
import "./ai.css";

type Review = {
  turn: string;
  stamp: string;
  busy: boolean;
  advice?: Advice;
  error?: keyof Strings["ai"]["errors"] | "offline";
  /** The server refused: Claude can be asked about this thread again from this time on. */
  until?: number;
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
    const before = get(row);
    const review = { turn: key, stamp: stamp(row), busy: true, advice: before?.advice };
    setReviews((previous) => new Map(previous).set(row.id, review));
    let result: Review;
    let pause = PAUSE_MS;
    try {
      const response = await rpc.call("advise", {
        threadId: row.id,
        start: row.start,
        working: row.state === "working",
      });
      if ("wait" in response) pause = response.wait * 1000;
      result =
        "advice" in response
          ? { ...review, busy: false, advice: response.advice }
          : "wait" in response
            ? // The estimate on screen is still the old one, so the old stamp stays and the auto refresh tries again.
              { ...review, busy: false, stamp: before?.stamp ?? review.stamp, until: Date.now() + pause }
            : { ...review, busy: false, error: response.error };
    } catch {
      result = { ...review, busy: false, error: "offline" };
    } finally {
      pending.current.delete(key);
      next.current = Date.now() + pause;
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
  const t = useWords();
  const context = useContext(Context)!;
  const now = useContext(AiTime);
  const review = context.get(row);
  const advice = review?.advice;
  const enabled = now !== null && !row.stale && !row.deferred && row.state !== "unknown";
  const active = enabled && canEstimate(row);
  const left = active && advice ? timeLeft(advice, now, t) : null;
  return { ...context, t: t.ai, review, advice, enabled, active, left, now };
}

export function AiShortcut({ row, expand }: { row: Entry; expand: () => void }) {
  const { t, review, active, left, advice } = useReview(row);
  if (!active) return null;
  return (
    <button className="dp-ai-link" onClick={expand}>
      {review?.busy ? t.short.busy : left ? `AI · ${left}` : advice ? t.short.ready : t.short.ask}
    </button>
  );
}

export function AiPanel({ row, readiness = false }: { row: Entry; readiness?: boolean }) {
  const words = useWords();
  const { t, review, advice, enabled, active, left, auto, toggle, request, refresh, clear, now } =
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
                    ? t.left(left)
                    : active
                      ? advice.range
                        ? t.expired
                        : t.unknown
                      : t.review}
                </strong>
                <span>{t.confidence[advice.confidence]}</span>
                <time>{clock(advice.at, words)}</time>
              </div>
              <div>{advice.assessment}</div>
              {advice.steps.map((step, index) => (
                <div className="dp-ai-step" key={index}>
                  <span>{t.steps[step.status]}</span>
                  {step.text}
                </div>
              ))}
              {advice.limited && <small>{t.limited}</small>}
              {changed && <small>{t.changed}</small>}
            </>
          )}
          {review?.error && <div role="alert">{review.error === "offline" ? t.offline : t.errors[review.error]}</div>}
          {/* Rounded up to the minute the clock shows, so the time named is never too early. */}
          {review?.until && review.until > Date.now() && <div>{t.wait(clock(review.until + 59_999, words))}</div>}
        </div>
      </AnimatedHeight>
      <div className="dp-ai-actions">
        <button className="dp-ai-link" onClick={() => request(row)} disabled={review?.busy}>
          {review?.busy
            ? t.busy
            : advice
              ? t.again
              : active
                ? t.ask
                : t.askReview}
        </button>
        {active && advice && (
          <label>
            <input
              type="checkbox"
              checked={auto === key}
              disabled={review?.busy}
              onChange={(e) => toggle(e.target.checked ? key : null)}
            />
            {t.auto}
          </label>
        )}
        {review && !review.busy && <button onClick={() => clear(row)}>{t.clear}</button>}
      </div>
      {!advice && <small>{t.note}</small>}
    </div>
  );
}
