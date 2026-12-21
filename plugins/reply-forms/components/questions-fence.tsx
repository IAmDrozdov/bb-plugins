// The `questions` fence drawn as a form: answers are saved as you pick and sent through the thread's composer.
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Markdown, experimental_copyToClipboard, useComposers, useRpc } from "@get-bb/plugin-sdk/app";
import type { ExperimentalCodeFenceRendererProps } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../server";
import { Button } from "@/components/ui/button";
import { sendThroughComposer } from "@/lib/composer-send";
import { cn } from "@/lib/utils";
import {
  selectionSummary,
  formatReply,
  initialState,
  isOptional,
  parseQuestionSet,
  restoreState,
  unanswered,
  type Answer,
  type FormState,
  type Question,
  type QuestionSet,
} from "@/lib/questions";
import { strings, type Strings } from "@/lib/strings";

const SAVE_DELAY_MS = 400;
const FIELD =
  "block w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm pointer-coarse:text-[16px] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-70";

/** Plain text with `code` spans; labels are not Markdown. */
function InlineText({ text }: { text: string }) {
  const parts = text.split("`");
  if (parts.length < 3) return <>{text}</>;
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 && i < parts.length - 1 ? (
          <code key={i} className="rounded bg-secondary px-1 py-0.5 font-mono text-[0.85em]">
            {part}
          </code>
        ) : (
          <span key={i}>{i % 2 === 1 ? `\`${part}` : part}</span>
        ),
      )}
    </>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="my-3 min-w-0 rounded-lg border border-border bg-card p-4 max-sm:p-3 text-card-foreground [overflow-wrap:anywhere] pointer-coarse:[&_button]:min-h-11">{children}</div>;
}

const QuestionBlock = memo(function QuestionBlock({
  question,
  answer,
  group,
  locked,
  flagged,
  t,
  update,
}: {
  question: Question;
  answer: Answer;
  group: string;
  locked: boolean;
  flagged: boolean;
  t: Strings;
  update: (id: string, patch: Partial<Answer>) => void;
}) {
  const onChange = (patch: Partial<Answer>) => update(question.id, patch);
  const titleId = useId();
  const [noteOpen, setNoteOpen] = useState(answer.note !== "");
  useEffect(() => {
    if (answer.note !== "") setNoteOpen(true);
  }, [answer.note]);
  const kind = question.multi ? "checkbox" : "radio";
  const freeTextOnly = question.options.length === 0;
  const row = (selected: boolean) =>
    cn(
      "flex items-start gap-2.5 px-3 py-2.5 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-ring pointer-coarse:min-h-11 pointer-coarse:py-2.5",
      selected && "bg-secondary/50",
      locked ? "cursor-default" : "cursor-pointer hover:bg-secondary/40",
    );
  const pick = (id: string) => {
    if (!question.multi) return onChange({ choices: [id], otherSelected: false });
    const has = answer.choices.includes(id);
    onChange({ choices: has ? answer.choices.filter((c) => c !== id) : [...answer.choices, id] });
  };
  const pickOther = () =>
    question.multi
      ? onChange({ otherSelected: !answer.otherSelected })
      : onChange({ choices: [], otherSelected: true });

  return (
    // Not a fieldset: a browser lifts its legend over the top edge, so a frame around it is never even.
    <div role="group" aria-labelledby={titleId} className="relative min-w-0 space-y-2">
      <div id={titleId} className="text-sm font-semibold">
        <span className="mr-2 text-muted-foreground">{question.id}</span>
        <InlineText text={question.title} />
        {isOptional(question) ? (
          <span className="ml-2 whitespace-nowrap text-xs font-normal text-muted-foreground">{t.optional}</span>
        ) : null}
      </div>
      {question.body === undefined ? null : (
        <Markdown content={question.body} className="text-sm text-muted-foreground" />
      )}
      <div className={cn("overflow-hidden", !freeTextOnly && "divide-y divide-border rounded-xl border border-border")}>
      {question.options.map((option) => {
        const selected = answer.choices.includes(option.id);
        return (
          <label key={option.id} className={row(selected)}>
            <input
              type={kind}
              name={group}
              checked={selected}
              disabled={locked}
              onChange={() => pick(option.id)}
              className={question.multi ? "mt-0.5 size-4 pointer-coarse:size-5 shrink-0 accent-[var(--file-accent)]" : "sr-only"}
            />
            <span className="min-w-0 flex-1">
              <span className="font-medium">{option.id}.</span> <InlineText text={option.label} />
              {option.recommended === true ? (
                <span className="ml-2 text-xs text-muted-foreground">
                  · {t.recommended}
                </span>
              ) : null}
              {option.detail === undefined ? null : (
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  <InlineText text={option.detail} />
                </span>
              )}
            </span>
            {!question.multi && <span aria-hidden className="w-4 shrink-0 text-center font-semibold text-file-accent">{selected ? "✓" : null}</span>}
          </label>
        );
      })}
      {freeTextOnly || !question.allowOther ? null : (
        <label className={row(answer.otherSelected)}>
          <input
            type={kind}
            name={group}
            checked={answer.otherSelected}
            disabled={locked}
            onChange={pickOther}
            className={question.multi ? "mt-0.5 size-4 pointer-coarse:size-5 shrink-0 accent-[var(--file-accent)]" : "sr-only"}
          />
          <span className="flex-1 font-medium">{t.other}</span>
          {!question.multi && answer.otherSelected && <span aria-hidden className="w-4 text-center font-semibold text-file-accent">✓</span>}
        </label>
      )}
      {answer.otherSelected ? (
        <textarea
          rows={2}
          value={answer.other}
          disabled={locked}
          placeholder={freeTextOnly ? t.answerPlaceholder : t.otherPlaceholder}
          onChange={(event) => onChange({ other: event.target.value })}
          className={cn(FIELD, !freeTextOnly && "rounded-none border-0 focus-visible:ring-inset")}
        />
      ) : null}
      </div>
      {noteOpen ? (
        <textarea
          rows={2}
          value={answer.note}
          disabled={locked}
          placeholder={t.notePlaceholder}
          onChange={(event) => onChange({ note: event.target.value })}
          className={FIELD}
        />
      ) : locked || freeTextOnly ? null : (
        <button
          type="button"
          onClick={() => setNoteOpen(true)}
          className="block cursor-pointer text-xs leading-none text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          + {t.addNote}
        </button>
      )}
      {flagged ? (
        <span
          aria-hidden
          data-flag-frame=""
          className="pointer-events-none absolute -inset-x-2 -bottom-2 -top-1 rounded-lg border border-destructive"
        />
      ) : null}
    </div>
  );
});

function QuestionsForm({ set, storageKey, threadId }: { set: QuestionSet; storageKey: string; threadId: string }) {
  const t = strings(set.locale);
  const rpc = useRpc<typeof rpcContract>();
  const composers = useComposers();
  const [state, setState] = useState<FormState>(() => initialState(set));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flagged, setFlagged] = useState<readonly string[]>([]);
  const [generalOpen, setGeneralOpen] = useState(false);
  const touched = useRef(false);
  const unsaved = useRef(false);
  const latest = useRef(state);
  latest.current = state;

  const save = useCallback(
    (next: FormState) => {
      unsaved.current = false;
      // A failed save only loses the draft answers; the form itself keeps working.
      rpc.call("form_state_set", { key: storageKey, state: JSON.stringify(next) }).catch(() => undefined);
    },
    [rpc, storageKey],
  );

  useEffect(() => {
    let live = true;
    rpc.call("form_state_get", { key: storageKey }).then(
      (result) => {
        if (!live || touched.current) return;
        const restored = restoreState(set, result.state);
        setState(restored);
        if (restored.general !== "") setGeneralOpen(true);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [rpc, storageKey, set]);

  useEffect(() => {
    if (!touched.current) return;
    unsaved.current = true;
    const timer = setTimeout(() => save(state), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [state, save]);
  useEffect(
    () => () => {
      if (unsaved.current) save(latest.current);
    },
    [save],
  );

  const change = useCallback((next: (current: FormState) => FormState) => {
    touched.current = true;
    setState(next);
  }, []);
  const updateAnswer = useCallback((id: string, patch: Partial<Answer>) => {
    change((current) => ({
      ...current,
      answers: {
        ...current.answers,
        [id]: { ...(current.answers[id] ?? initialState(set).answers[id]!), ...patch },
      },
    }));
  }, [change, set]);
  const summary = selectionSummary(set, state, t.other);
  const locked = state.submittedAt !== null || busy;

  const submit = async () => {
    const missing = unanswered(set, state);
    setFlagged(missing);
    if (missing.length > 0) {
      setError(`${t.missing} ${missing.join(", ")}`);
      return;
    }
    const text = formatReply(set, state, t.reply);
    const composer = composers.find((c) => c.scope.kind === "thread" && c.scope.threadId === threadId);
    setBusy(true);
    setError(null);
    try {
      if (composer === undefined) {
        await experimental_copyToClipboard({ text });
        setError(t.noComposer);
        return;
      }
      await sendThroughComposer(composer, text);
      const sent = { ...state, submittedAt: new Date().toISOString() };
      touched.current = true;
      setState(sent);
      save(sent);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const sentAt =
    state.submittedAt === null
      ? null
      : new Date(state.submittedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  return (
    <Shell>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="text-sm font-semibold">
          <InlineText text={set.title} />
        </div>
        <div className="shrink-0 text-xs text-muted-foreground">{t.count(set.questions.length)}</div>
      </div>
      {set.intro === undefined ? null : (
        <Markdown content={set.intro} className="mt-2 text-sm text-muted-foreground" />
      )}
      <div className="mt-4 space-y-5">
        {set.questions.map((question) => (
          <QuestionBlock
            key={question.id}
            question={question}
            answer={state.answers[question.id] ?? initialState(set).answers[question.id]!}
            group={`${storageKey}:${question.id}`}
            locked={locked}
            flagged={flagged.includes(question.id)}
            t={t}
            update={updateAnswer}
          />
        ))}
      </div>
      <div className="mt-5 space-y-3 border-t border-border pt-4">
        {generalOpen || state.general !== "" ? (
          <textarea
            rows={2}
            value={state.general}
            disabled={locked}
            placeholder={t.general}
            onChange={(event) => change((current) => ({ ...current, general: event.target.value }))}
            className={FIELD}
          />
        ) : locked ? null : (
          <button
            type="button"
            onClick={() => setGeneralOpen(true)}
            className="cursor-pointer text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            + {t.general}
          </button>
        )}
        {error === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="sticky bottom-0 mt-2 flex items-center justify-end gap-3 bg-card py-1 max-sm:pb-[max(4px,env(safe-area-inset-bottom))]">
          <span className="line-clamp-2 min-w-0 flex-1 text-xs text-muted-foreground" title={summary}>{summary}</span>
          {state.submittedAt === null ? (
            <Button type="button" size="sm" disabled={busy} onClick={submit}>
              {busy ? t.sending : t.send}
            </Button>
          ) : (
            <>
              <span className="text-sm text-muted-foreground">
                {t.sent} · {sentAt}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => change((current) => ({ ...current, submittedAt: null }))}
              >
                {t.edit}
              </Button>
            </>
          )}
      </div>
    </Shell>
  );
}

export function QuestionsFence({ code, language, status, index, message, Original }: ExperimentalCodeFenceRendererProps) {
  const parsed = useMemo(() => (status === "streaming" ? null : parseQuestionSet(code)), [code, status]);
  if (parsed === null) {
    return (
      <Shell>
        <p className="text-sm text-muted-foreground">{strings().writing}</p>
      </Shell>
    );
  }
  if (!parsed.ok) {
    return (
      <div className="my-3 space-y-2">
        <p role="alert" className="text-sm text-destructive">
          {strings().invalid}: {parsed.error}
        </p>
        <Original />
      </div>
    );
  }
  const storageKey = `${message.id}#${language}#${index}`.replace(/[^\w.:#-]/g, "_");
  return <QuestionsForm set={parsed.set} storageKey={storageKey} threadId={message.threadId} />;
}
