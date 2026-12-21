// One fix: why, what changes, the gates, the steps with their logs, the CI/CD state, and the decision.
import { experimental_Diff as Diff, experimental_useRpcMutation as useRpcMutation, experimental_useRpcQuery as useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { rpcContract } from "./contract";
import { idTime, isWaiting, type FixDetail, type Gate, type Step } from "./model";
import { AnimatedHeight, useNow } from "./motion";
import { ago, duration, FIX_STATUSES, label, own, parse, plural, when } from "./text";
import { Confirm, Mark, message, Pill, Problem, Quiet, Strip, type Tone, Unfold } from "./ui";

const FIX_TONES: Record<string, Tone> = {
  preparing: "busy",
  running: "busy",
  "awaiting-approval": "warn",
  done: "good",
  failed: "bad",
  "rolled-back": "bad",
  blocked: "bad",
  damaged: "bad",
};
function FixPill({ fix: { status, stalled } }: { fix: { status: string; stalled: boolean } }) {
  if (stalled) return <Pill tone="bad">Остановилось</Pill>;
  return <Pill tone={own(FIX_TONES, status) ?? "quiet"}>{label(FIX_STATUSES, status)}</Pill>;
}

function LogView({ fixId, step }: { fixId: string; step: Step }) {
  const { data, error } = useRpcQuery({ contract: rpcContract, method: "log_get", input: { fixId, stepId: step.id } });
  const box = useRef<HTMLPreElement>(null);
  const follow = step.status === "running";
  useEffect(() => {
    if (follow && box.current !== null) box.current.scrollTop = box.current.scrollHeight;
  }, [data?.text, follow]);
  if (error !== null && data === undefined) return <Problem className="px-2 pb-2">{message(error)}</Problem>;
  if (data === undefined) return <p className="px-2 pb-2 text-xs text-muted-foreground">Загружаю журнал…</p>;
  if (!data.found) return <p className="px-2 pb-2 text-xs text-muted-foreground">Файла журнала нет.</p>;
  return (
    <div className="px-2 pb-2">
      {data.skippedBytes > 0 ? <p className="pb-1 text-xs text-muted-foreground">Показан конец журнала, начало пропущено.</p> : null}
      <pre ref={box} tabIndex={0} aria-label={`Журнал: ${step.title}`} className="max-h-80 overflow-auto whitespace-pre rounded-lg bg-background px-3 py-2 font-mono text-xs leading-relaxed">
        {data.text === "" ? "Журнал пуст." : data.text}
      </pre>
    </div>
  );
}

function Elapsed({ since }: { since: number }) {
  return <>{duration(Math.max(0, useNow() - since))}</>;
}

function StepRow({ fixId, step, last }: { fixId: string; step: Step; last: boolean }) {
  const started = parse(step.startedAt);
  const finished = parse(step.finishedAt);
  const passed = step.status === "pending" || step.status === "skipped";
  return (
    <li className="relative flex gap-3 pb-1">
      {last ? null : <span aria-hidden className={cn("absolute bottom-0 left-[7.5px] top-6 w-px", step.status === "ok" ? "bg-success/50" : "bg-border")} />}
      <span className="relative z-10 mt-1.5">
        <Mark status={step.status} />
      </span>
      <div className="min-w-0 flex-1 pb-2 pt-1">
        <div className="flex items-baseline gap-3">
          <p className={cn("min-w-0 flex-1 break-words text-sm leading-6", passed && "text-muted-foreground")}>{step.title || step.id}</p>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {step.status === "waiting" ? (
              "ждёт тебя"
            ) : step.status === "skipped" ? (
              "пропущено"
            ) : started !== null && finished !== null ? (
              duration(finished - started)
            ) : step.status === "running" && started !== null ? (
              <Elapsed since={started} />
            ) : null}
          </span>
        </div>
        {step.note ? <p className={cn("whitespace-pre-wrap break-words text-xs leading-5", step.status === "failed" ? "text-destructive-text" : "text-muted-foreground")}>{step.note}</p> : null}
        {step.log === null ? null : (
          <div className="-ml-2">
            <Unfold nested title="Журнал">
              <LogView fixId={fixId} step={step} />
            </Unfold>
          </div>
        )}
      </div>
    </li>
  );
}

function Pipeline({ title, fixId, steps }: { title: string; fixId: string; steps: Step[] }) {
  if (steps.length === 0) return null;
  return (
    <section aria-label={title} className="min-w-0 px-3 py-2.5">
      <h4 className="pb-1 text-xs font-medium text-muted-foreground">{title}</h4>
      <ol>
        {steps.map((step, index) => (
          <StepRow key={`${step.id}:${index}`} fixId={fixId} step={step} last={index === steps.length - 1} />
        ))}
      </ol>
    </section>
  );
}

function Gates({ gates }: { gates: Gate[] }) {
  if (gates.length === 0) return null;
  const passed = gates.filter((gate) => gate.status === "ok").length;
  const blocked = gates.some((gate) => gate.status === "blocked");
  const later = gates.filter((gate) => gate.status === "pending").length;
  return (
    <Unfold title="Условия" open={blocked} summary={<span className={cn(blocked && "text-destructive-text")}>{later > 0 && passed + later === gates.length ? `${passed} пройдено, ${later} позже` : `${passed} из ${gates.length} пройдено`}</span>}>
      <ul className="flex flex-col gap-2 px-3 pb-3 pt-1">
        {gates.map((gate, index) => (
          <li key={index} className="flex gap-3">
            <span className="mt-0.5">
              <Mark status={gate.status} />
            </span>
            <div className="min-w-0">
              <p className="break-words text-sm leading-5">{gate.title}</p>
              {gate.note ? <p className="break-words text-xs leading-5 text-muted-foreground">{gate.note}</p> : null}
            </div>
          </li>
        ))}
      </ul>
    </Unfold>
  );
}

function DiffBody({ id }: { id: string }) {
  const { data, error } = useRpcQuery({ contract: rpcContract, method: "fix_diff", input: { id } });
  if (error !== null && data === undefined) return <Problem className="px-3 pb-3">{message(error)}</Problem>;
  if (data === undefined) return <p className="px-3 pb-3 text-sm text-muted-foreground">Загружаю изменения…</p>;
  return (
    <div className="flex flex-col gap-3 px-3 pb-3">
      {data.files.map((file, index) => (
        <figure key={index} className="min-w-0 overflow-hidden rounded-lg border border-border/70">
          <figcaption className="break-all border-b border-border/70 bg-background px-3 py-1.5 font-mono text-xs text-muted-foreground">{file.path || "Изменения"}</figcaption>
          <div className="max-h-[28rem] overflow-auto text-xs">
            <Diff patch={file.patch} path={file.path || "changes.diff"} overflow="scroll" />
          </div>
        </figure>
      ))}
      {data.truncated ? <p className="text-xs text-muted-foreground">Изменений больше, чем помещается здесь: показано начало.</p> : null}
    </div>
  );
}

/** «Выкатить» asks once more; «Отклонить правку» does not: nothing changes on the server. */
function Decision({ fix }: { fix: FixDetail }) {
  const approve = useRpcMutation({ contract: rpcContract, method: "fix_approve" });
  const reject = useRpcMutation({ contract: rpcContract, method: "fix_reject" });
  const [asking, setAsking] = useState(false);
  const [sent, setSent] = useState(false);
  /** The version of the fix that the question is about. */
  const [seen, setSeen] = useState(0);
  const pending = approve.isPending || reject.isPending || sent;
  const error = approve.error ?? reject.error;
  /** The closing question still takes clicks for a moment. */
  const sending = useRef(false);
  const send = (decision: () => Promise<unknown>) => {
    if (sending.current) return;
    sending.current = true;
    approve.reset();
    reject.reset();
    decision()
      .then(
        () => setSent(true),
        () => {},
      )
      .finally(() => (sending.current = false));
  };
  return (
    <div className="px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled={pending} className="min-w-fit flex-1 pointer-coarse:h-11 @2xl:flex-none" onClick={() => {
            setSeen(fix.updatedAt);
            setAsking(true);
          }}>
          {approve.isPending ? "Отправляю…" : "Выкатить"}
        </Button>
        <Button type="button" variant="outline" disabled={pending} className="min-w-fit flex-1 pointer-coarse:h-11 @2xl:flex-none" onClick={() => send(() => reject.mutate({ id: fix.id }))}>
          Отклонить правку
        </Button>
      </div>
      {error === null ? null : <Problem className="pt-2">{message(error)}</Problem>}
      <Confirm
        open={asking}
        title={`Выкатить ${fix.title}?`}
        text={`Движок выкатит исправление на живой сервер${fix.target ? " (" + fix.target + ")" : ""} и проверит, что всё работает. Ход виден здесь.`}
        action="Выкатить"
        onClose={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          send(() => approve.mutate({ id: fix.id, updatedAt: seen }));
        }}
      />
    </div>
  );
}

/** The one file of a change that the title already tells in full, or null. */
function toldByTitle({ title, changes }: FixDetail): string | null {
  const [change, ...more] = changes;
  if (change === undefined || more.length > 0 || change.file === null) return null;
  return [change.component, change.from, change.to].every((part) => part !== null && title.includes(part)) ? change.file : null;
}

function Changes({ fix }: { fix: FixDetail }) {
  if (fix.changes.length === 0 || toldByTitle(fix) !== null) return null;
  return (
    <ul className="flex flex-col gap-1 pt-3">
      {fix.changes.map((change, index) => (
        <li key={index} className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="break-all font-medium">{change.component}</span>
          <span className="tabular-nums text-muted-foreground">{change.from ?? "нет"}</span>
          <Icon name="ArrowRight" aria-label="станет" className="size-3 self-center text-subtle-foreground" />
          <span className="font-medium tabular-nums text-success-foreground">{change.to ?? "удалится"}</span>
          {change.file === null ? null : <span className="break-all font-mono text-xs text-muted-foreground">{change.file}</span>}
        </li>
      ))}
    </ul>
  );
}

function Commit({ fix }: { fix: FixDetail }) {
  if (fix.commit === null) return null;
  const { hash, pushed, note } = fix.commit;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm">
      <Icon name="GitBranch" aria-hidden className="size-4 text-muted-foreground" />
      <span className="font-mono">{hash || "коммит"}</span>
      <Pill tone={pushed ? "good" : "warn"}>{pushed ? "На GitHub" : "Не отправлен"}</Pill>
      {note ? <span className="min-w-0 break-words text-muted-foreground">{note}</span> : null}
    </div>
  );
}

/** Where a fix comes from when its audit has no row in the list. */
function foundBy({ runId }: FixDetail, now: number): string {
  const at = parse(runId === null ? null : idTime(runId));
  return at === null ? "Нашёл прогон, которого нет в этом списке." : `Нашёл прогон ${when(at, now)}, его нет в этом списке.`;
}

function FixBody({ fix, guest }: { fix: FixDetail; guest: boolean }) {
  const now = useNow();
  const steps = (cicd: boolean) => fix.steps.filter((step) => (step.group === "cicd") === cicd);
  const created = parse(fix.createdAt);
  const approved = parse(fix.approval.at);
  const file = toldByTitle(fix);
  // A waiting fix shows the decision first and folds the way it came.
  const waiting = isWaiting(fix);
  const way = (
    <>
      <Pipeline title="Исправление" fixId={fix.id} steps={steps(false)} />
      <Pipeline title="CI/CD" fixId={fix.id} steps={steps(true)} />
    </>
  );
  return (
    <section aria-label={`Исправление ${fix.title}`} className="divide-y divide-border/60">
      <div className="px-3 py-2.5">
        <div className="flex items-start gap-3">
          <h3 className="min-w-0 flex-1 break-words text-sm font-semibold leading-5">{fix.title || "Исправление"}</h3>
          {!waiting && <FixPill fix={fix} />}
        </div>
        {fix.why ? <p className="whitespace-pre-wrap break-words pt-1 text-sm leading-5 text-muted-foreground">{fix.why}</p> : null}
        <Changes fix={fix} />
        {waiting && <p className="mt-2 text-sm font-medium [overflow-wrap:anywhere]">
          <span className="font-normal text-muted-foreground">Куда выкатываем　</span>
          {fix.target ? fix.target + " · " : ""}живой сервер
        </p>}
        <p className="pt-1.5 text-xs leading-5 text-muted-foreground">
          {file === null ? null : <span className="break-all font-mono">{file}</span>}
          {created === null ? null : `${file === null ? "Началось" : " · началось"} ${when(created, now)}`}
          {fix.mode === "auto" ? " · без вопроса" : ""}
          {fix.approval.decision === "approved" && approved !== null ? ` · разрешено ${when(approved, now)}` : ""}
        </p>
        {guest ? <p className="text-xs leading-5 text-muted-foreground">{foundBy(fix, now)}</p> : null}
        {fix.stalled ? <Problem className="pt-1.5">{`Запись не меняется: последний раз ${ago(fix.updatedAt, now)}. Похоже, движок остановился.`}</Problem> : null}
      </div>
      {waiting ? null : way}
      <Commit fix={fix} />
      <Gates gates={fix.gates} />
      {fix.hasDiff ? (
        <Unfold title="Изменения в файлах" summary={fix.changes.length === 0 ? null : plural(new Set(fix.changes.map((change) => change.file)).size, "файл", "файла", "файлов")}>
          <DiffBody id={fix.id} />
        </Unfold>
      ) : null}
      {!waiting ? null : fix.approval.decision === null ? <Decision fix={fix} /> : <p className="px-3 py-2.5 text-sm text-muted-foreground">Решение отправлено, жду движок.</p>}
      {waiting && fix.steps.length > 0 ? (
        <Unfold title="Ход" summary={<Strip steps={fix.steps} />}>
          <div className="divide-y divide-border/60 border-t border-border/60">{way}</div>
        </Unfold>
      ) : null}
    </section>
  );
}

/** A fix read by its id; `missing` and a damaged file are told apart. */
export function FixById({ id, guest = false }: { id: string; guest?: boolean }) {
  const { data, error } = useRpcQuery({ contract: rpcContract, method: "fix_get", input: { id } });
  return (
    <AnimatedHeight>
      {data === undefined ? (
        error === null ? <Quiet>Загружаю исправление…</Quiet> : <Problem className="px-3 py-2.5">{message(error)}</Problem>
      ) : data.status === "ok" ? (
        <FixBody fix={data.value} guest={guest} />
      ) : (
        <Quiet>{data.status === "missing" ? "Записи этого исправления больше нет." : `Запись исправления не читается. ${data.message}`}</Quiet>
      )}
    </AnimatedHeight>
  );
}
