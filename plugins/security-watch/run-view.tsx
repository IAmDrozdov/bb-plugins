// An opened run: the proof, the fix it led to, what was checked and found, the news, the sources and the messages.
import { experimental_useRpcQuery as useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { rpcContract } from "./contract";
import { FixById } from "./fix-view";
import { severityRank, type Check, type Finding, type FixSummary, type RunDetail, type TargetResult } from "./model";
import { ago, DECISIONS, duration, findingsCount, label, own, parse, plural, SEVERITIES, STATUSES, when } from "./text";
import { Mark, message, Outside, Pill, Problem, Quiet, Unfold, type Tone } from "./ui";

const SEVERITY_TONES: Record<string, Tone> = { critical: "bad", high: "bad", medium: "warn" };
const PAGE = 20;

function CheckRow({ check }: { check: Check }) {
  const summary = (
    <span className="flex min-w-0 items-baseline justify-end gap-2 text-xs">
      <span className="min-w-0 truncate">{check.scope || (check.status === "ok" ? "" : label(STATUSES, check.status))}</span>
      {check.durationMs !== null && check.durationMs > 0 ? <span className="shrink-0 tabular-nums">{duration(check.durationMs)}</span> : null}
    </span>
  );
  const title = <span className={cn(check.status === "failed" ? "text-destructive-text" : "text-foreground")}>{check.title || check.id}</span>;
  if (check.details.length === 0 && check.scope === "")
    return (
      <div className="flex items-center gap-3 px-2 py-1">
        <Mark status={check.status} />
        <span className="shrink-0 text-sm">{title}</span>
        <span className="min-w-0 flex-1 text-right text-muted-foreground">{summary}</span>
      </div>
    );
  return (
    <Unfold nested mark={<Mark status={check.status} />} title={title} summary={summary} open={check.status === "failed"}>
      <ul className="flex flex-col gap-1 pb-2 pl-9 pr-2 text-xs leading-5 text-muted-foreground">
        {check.scope === "" ? null : <li className="break-words text-foreground">{check.scope}</li>}
        {check.details.map((detail, index) => (
          <li key={index} className="break-words">
            {detail}
          </li>
        ))}
      </ul>
    </Unfold>
  );
}

function Checked({ run }: { run: RunDetail }) {
  const checks = run.targets.flatMap((target) => target.checks);
  const ended = checks.filter((check) => check.status === "ok").length;
  const trouble = run.targets.some((target) => target.status === "failed") || checks.some((check) => check.status === "failed");
  return (
    <Unfold
      title="Проверено"
      open={trouble || run.state === "running"}
      summary={
        checks.length === 0
          ? "ничего"
          : `${plural(run.targets.length, "папка", "папки", "папок")}, ${ended === checks.length ? plural(checks.length, "проверка", "проверки", "проверок") : `прошло ${ended} из ${plural(checks.length, "проверки", "проверок", "проверок")}`}`
      }
    >
      <div className="flex flex-col gap-2 px-1 pb-2">
        {run.targets.map((target: TargetResult, index) => (
          <section key={index} aria-label={target.name}>
            <h3 className="flex min-w-0 items-baseline gap-2 px-2 pb-1 text-xs text-muted-foreground">
              <span className="font-medium">{target.name || target.id}</span>
              <span className="min-w-0 truncate font-mono text-[11px]">{target.path}</span>
            </h3>
            {target.checks.map((check, at) => (
              <CheckRow key={at} check={check} />
            ))}
          </section>
        ))}
      </div>
    </Unfold>
  );
}

function FindingItem({ finding, run }: { finding: Finding; run: RunDetail }) {
  const target = run.targets.find((each) => each.id === finding.target);
  const ids = finding.ids.join(", ");
  return (
    <li className="px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Pill tone={own(SEVERITY_TONES, finding.severity) ?? "quiet"}>{label(SEVERITIES, finding.severity) || "Без оценки"}</Pill>
        <span className="min-w-0 break-all text-sm font-medium">{finding.component || finding.key}</span>
        <span className="text-sm tabular-nums text-muted-foreground">
          {finding.installed ?? "?"} → {finding.fixed ?? "исправления нет"}
        </span>
        {finding.exploited ? <Pill tone="bad">Используют в атаках</Pill> : null}
        {finding.isNew ? <Pill tone="busy">Новая</Pill> : null}
        {finding.state === "fixed" ? <Pill tone="good">Исправлена</Pill> : null}
      </div>
      {finding.title ? <p className="break-words pt-1 text-sm leading-5">{finding.title}</p> : null}
      <p className="break-words pt-1 text-sm leading-5 text-muted-foreground">
        <span className="font-medium text-foreground">{label(DECISIONS, finding.decision)}</span>
        {finding.reason ? `. ${finding.reason}` : ""}
      </p>
      <p className="flex flex-wrap gap-x-3 gap-y-0.5 pt-1 text-xs leading-5 text-muted-foreground">
        {ids === "" ? null : <Outside href={finding.url}>{ids}</Outside>}
        {ids === "" && finding.url !== null ? <Outside href={finding.url}>источник</Outside> : null}
        {run.targets.length > 1 && target !== undefined ? <span>{target.name}</span> : null}
        {finding.where.length === 0 ? null : <span className="break-words">{finding.where.join(", ")}</span>}
        {finding.internetFacing ? <span>доступно из интернета</span> : null}
        {finding.epss === null ? null : <span title="EPSS: вероятность атаки за 30 дней">вероятность атаки {(finding.epss * 100).toLocaleString("ru-RU", { maximumFractionDigits: 1 })}%</span>}
        {finding.state === "known" ? <span>была до первой проверки</span> : null}
      </p>
    </li>
  );
}

const DECISION_ORDER = ["stop", "fix", "message", "weekly", "silent"];
const decisionRank = (decision: string) => (DECISION_ORDER.includes(decision) ? DECISION_ORDER.indexOf(decision) : 2.5);

function FindingList({ findings, run }: { findings: Finding[]; run: RunDetail }) {
  const [shown, setShown] = useState(PAGE);
  return (
    <>
      <ul className="divide-y divide-border/60">
        {findings.slice(0, shown).map((finding, index) => (
          <FindingItem key={`${finding.key}:${index}`} finding={finding} run={run} />
        ))}
      </ul>
      {findings.length > shown ? (
        <div className="px-3 pb-2.5">
          <Button type="button" variant="ghost" size="sm" className="pointer-coarse:h-11" onClick={() => setShown(shown + PAGE * 2)}>
            {`Показать ещё ${Math.min(PAGE * 2, findings.length - shown)}`}
          </Button>
        </div>
      ) : null}
    </>
  );
}

function Found({ run }: { run: RunDetail }) {
  const sorted = [...run.findings].sort((a, b) => decisionRank(a.decision) - decisionRank(b.decision) || severityRank(a.severity) - severityRank(b.severity));
  const loud = sorted.filter((finding) => finding.decision !== "silent");
  const silent = sorted.filter((finding) => finding.decision === "silent");
  if (run.findingsTotal === 0)
    return (
      <div className="flex items-center gap-3 px-3 py-2 text-sm leading-5">
        <span>Найдено</span>
        <span className="flex-1 pr-6.5 text-right text-xs text-muted-foreground">{run.state === "running" ? "пока ничего" : run.state === "ok" ? "ничего" : "неизвестно"}</span>
      </div>
    );
  return (
    <Unfold title="Найдено" summary={findingsCount(run.findingsTotal)} open={loud.length > 0}>
      {loud.length > 0 ? <FindingList findings={loud} run={run} /> : null}
      {silent.length > 0 ? (
        <div className="px-1 pb-2">
          <Unfold nested title={`Без сообщения: ${findingsCount(silent.length)}`}>
            <FindingList findings={silent} run={run} />
          </Unfold>
        </div>
      ) : null}
      {run.findingsTotal > run.findings.length ? <p className="px-3 pb-2.5 text-xs text-muted-foreground">{`Показаны первые ${run.findings.length.toLocaleString("ru-RU")}, остальные только в файле записи.`}</p> : null}
    </Unfold>
  );
}

function News({ run }: { run: RunDetail }) {
  const { seen, aboutUs, items } = run.news;
  if (seen === null && items.length === 0) return null;
  const now = Date.now();
  return (
    <Unfold title="Новости" open={items.length > 0} summary={items.length > 0 ? plural(items.length, "важная", "важные", "важных") : `важных нет, просмотрено ${(seen ?? 0).toLocaleString("ru-RU")}`}>
      {items.length === 0 ? (
        <p className="px-3 pb-3 text-sm leading-5 text-muted-foreground">
          {`Просмотрено ${plural(seen ?? 0, "новость", "новости", "новостей")}${aboutUs === null ? "" : `, про то, что проверяется: ${aboutUs}`}. Ни одна не требует действий.`}
        </p>
      ) : (
        <ul className="divide-y divide-border/60">
          {items.map((item, index) => {
            const published = parse(item.publishedAt);
            return (
              <li key={index} className="px-3 py-2.5 text-sm leading-5">
                <p className="break-words font-medium">
                  <Outside href={item.url}>{item.title || "Без названия"}</Outside>
                </p>
                {item.why ? <p className="break-words pt-1 text-muted-foreground">{item.why}</p> : null}
                <p className="pt-1 text-xs text-muted-foreground">{[item.source, item.component, published === null ? "" : when(published, now)].filter(Boolean).join(" · ")}</p>
              </li>
            );
          })}
        </ul>
      )}
    </Unfold>
  );
}

function Sources({ run }: { run: RunDetail }) {
  if (run.sources.length === 0) return null;
  const good = run.sources.filter((source) => source.status === "ok").length;
  const failed = run.sources.some((source) => source.status === "failed");
  const reference = parse(run.finishedAt) ?? parse(run.startedAt) ?? Date.now();
  return (
    <Unfold title="Источники" open={failed} summary={<span className={cn(failed && "text-destructive-text")}>{`${good} из ${run.sources.length} прочитаны`}</span>}>
      <ul className="flex flex-col gap-2 px-3 pb-3 pt-1">
        {run.sources.map((source, index) => {
          const asOf = parse(source.asOf);
          return (
            <li key={index} className="flex items-start gap-3 text-sm">
              <span className="mt-0.5">
                <Mark status={source.status} />
              </span>
              <span className="min-w-0 flex-1 break-words">
                {source.title || source.id}
                {source.note ? <span className="block text-xs leading-5 text-muted-foreground">{source.note}</span> : null}
              </span>
              {asOf === null ? null : <span className="shrink-0 text-xs leading-5 text-muted-foreground">{`данные: ${ago(asOf, reference).replace("только что", "свежие")}`}</span>}
            </li>
          );
        })}
      </ul>
    </Unfold>
  );
}

function Messages({ run }: { run: RunDetail }) {
  if (run.messages.length === 0) return null;
  const now = Date.now();
  return (
    <Unfold title="Сообщения тебе" summary={plural(run.messages.length, "сообщение", "сообщения", "сообщений")} open={run.messages.some((each) => !each.sent)}>
      <ul className="flex flex-col gap-3 px-3 pb-3 pt-1">
        {run.messages.map((each, index) => {
          const at = parse(each.at);
          return (
            <li key={index} className="max-w-prose">
              <p className="inline-block whitespace-pre-wrap break-words rounded-2xl rounded-bl-md bg-background px-3 py-2 text-sm leading-5">{each.text}</p>
              <p className={cn("pt-0.5 text-xs", each.sent ? "text-muted-foreground" : "text-destructive-text")}>
                {[at === null ? "" : when(at, now), each.sent ? "" : "не отправлено"].filter(Boolean).join(" · ")}
              </p>
            </li>
          );
        })}
      </ul>
    </Unfold>
  );
}

function Proven({ run, open }: { run: RunDetail; open: boolean }) {
  if (run.proof.length === 0) return null;
  const good = run.proof.filter((each) => each.status === "ok").length;
  const whole = good === run.proof.length;
  return (
    <Unfold title="Прогон настоящий" open={open || !whole} summary={<span className={cn(!whole && "text-destructive-text")}>{`сошлось ${good} из ${run.proof.length}`}</span>}>
      <ul className="flex flex-col gap-1.5 px-3 pb-3 pt-1">
        {run.proof.map((each, index) => (
          <li key={index} className="flex items-start gap-2.5 text-sm leading-5">
            <span className="mt-0.5">
              <Mark status={each.status} />
            </span>
            <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
              <span className="min-w-0 break-words">{each.title}</span>
              {each.note === "" ? null : <span className="min-w-0 break-words text-xs leading-5 tabular-nums text-muted-foreground">{each.note}</span>}
            </span>
          </li>
        ))}
      </ul>
    </Unfold>
  );
}

function Sections({ run, fixes, guests }: { run: RunDetail; fixes: FixSummary[]; guests: FixSummary[] }) {
  // A fix the record names but whose file is gone still shows, as missing.
  const fixIds = [...new Set([...run.fixIds, ...fixes.map((fix) => fix.id)])];
  return (
    <div className="divide-y divide-border/60 border-t border-border/60">
      {guests.map((fix) => (
        <FixById key={fix.id} id={fix.id} guest />
      ))}
      <Proven run={run} open={fixIds.length + guests.length === 0} />
      {fixIds.map((id) => (
        <FixById key={id} id={id} />
      ))}
      <Checked run={run} />
      <Found run={run} />
      <News run={run} />
      <Sources run={run} />
      <Messages run={run} />
    </div>
  );
}

export function RunDetails({ id, guests }: { id: string; guests: FixSummary[] }) {
  const { data, error } = useRpcQuery({ contract: rpcContract, method: "run_get", input: { id } });
  if (data === undefined) return error === null ? <Quiet>Загружаю запись…</Quiet> : <Problem className="px-3 pb-3">{message(error)}</Problem>;
  if (data.run.status === "ok") return <Sections run={data.run.value} fixes={data.fixes} guests={guests} />;
  return <Quiet>{data.run.status === "missing" ? "Записи этой проверки больше нет." : `Запись проверки не читается. ${data.run.message}`}</Quiet>;
}
