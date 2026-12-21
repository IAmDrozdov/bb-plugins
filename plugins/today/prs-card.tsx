// The user's open pull requests, with a per-repository filter and a repair of the broken ones.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { UrlLink, useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { ActivityMotion } from "@/components/ui/activity-motion";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { message, useLoad } from "./live";
import { Octicon, type OcticonName } from "./octicon";
import { Fold, Placeholder, Problem, Section } from "./section";
import type { PrFix, PullRequest, PullRequests, rpcContract } from "./server";

/** How often a list with a repair under way is re-read: an answered prompt sends no signal. */
const POLL_MS = 10_000;

const clock = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
const relative = new Intl.RelativeTimeFormat("ru", { numeric: "auto" });

/** "2 часа назад" for an ISO timestamp. */
export function ago(iso: string, now: number): string {
  const minutes = Math.round((now - Date.parse(iso)) / 60_000);
  if (minutes < 60) return relative.format(-Math.max(minutes, 0), "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return relative.format(-hours, "hour");
  return relative.format(-Math.round(hours / 24), "day");
}

/** `mono` for `acme/mono`. */
const shortName = (repo: string) => repo.split("/").pop() ?? repo;
const prName = (pr: PullRequest) => `${shortName(pr.repo)} #${pr.number}`;

interface Status {
  icon: OcticonName;
  label: string;
  color: string;
  /** The page of the PR that tells more, after its address. */
  page: string;
  /** What a click repairs instead of opening that page. */
  repair?: { label: string; className: string };
}
const CHECKS: Record<PullRequest["checks"], Status | null> = {
  passing: { icon: "check", label: "CI прошёл", color: "text-success", page: "/checks" },
  failing: {
    icon: "x",
    label: "CI упал",
    color: "text-destructive",
    page: "/checks",
    repair: { label: "Починить CI", className: "hover:bg-destructive/10 hover:text-destructive" },
  },
  pending: { icon: "dot-fill", label: "CI идёт", color: "text-warning", page: "/checks" },
  none: null,
};
// Not GitHub's check mark for an approval: beside the one for the checks it would read as CI.
const REVIEW: Record<PullRequest["review"], Status | null> = {
  approved: { icon: "thumbsup", label: "Одобрен", color: "text-success", page: "" },
  "changes-requested": { icon: "file-diff", label: "Нужны правки", color: "text-destructive", page: "" },
  "review-required": { icon: "eye", label: "Ждёт ревью", color: "text-muted-foreground", page: "" },
  none: null,
};
const conflictWith = (base: string): Status => ({
  icon: "git-merge",
  label: `Конфликт с ${base}`,
  color: "text-warning",
  page: "",
  repair: { label: "Починить конфликт", className: "hover:bg-warning/10 hover:text-warning" },
});

/** Text an icon opens into on hover or focus. It opens to the left, so the icon stays put. */
function HoverLabel({ always = false, className, children }: { always?: boolean; className?: string; children: string }) {
  return (
    <span className={cn(always ? null : "hidden group-hover:inline group-focus-visible:inline", className)}>
      {children}
    </span>
  );
}

/** An icon that names its action on hover or focus. */
function IconAction({
  label,
  name,
  hint,
  className,
  showLabel = false,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  /** The accessible name; it starts with the label. */
  name: string;
  hint: string;
  className: string;
  showLabel?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <span title={hint} className="flex shrink-0">
      <Button
        variant="ghost"
        size="sm"
        className={cn("group min-w-8 gap-1.5 px-2", className)}
        aria-label={name}
        disabled={disabled}
        onClick={onClick}
      >
        {/* Without a pointer that hovers, an action must still say what it does. */}
        <HoverLabel always={showLabel} className="[@media(hover:none)]:inline">
          {label}
        </HoverLabel>
        {children}
      </Button>
    </span>
  );
}

/** One column of a row: a state that leads to GitHub, or a broken one that leads to its repair. */
function StatusCell({
  status,
  pr,
  project,
  onRepair,
}: {
  status: Status | null;
  pr: PullRequest;
  project: string | null;
  /** Null while a repair is under way. */
  onRepair: (() => void) | null;
}) {
  // An empty cell keeps the columns in line from row to row.
  if (status === null) return <span aria-hidden className="size-8 shrink-0 max-sm:hidden" />;
  const name = prName(pr);
  if (status.repair !== undefined && onRepair !== null)
    return (
      <IconAction
        showLabel
        label={status.repair.label}
        name={`${status.repair.label}: ${name}${project === null ? "" : `, в проекте «${project}»`}`}
        hint={`${status.label}${project === null ? "" : `. Тред починки откроется в проекте «${project}»`}`}
        className={cn(status.color, status.repair.className)}
        onClick={onRepair}
      >
        <Octicon name={status.icon} />
      </IconAction>
    );
  return (
    <UrlLink
      href={`${pr.url}${status.page}`}
      aria-label={`${status.label}: ${name}`}
      className="group flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <span className="text-muted-foreground">{status.label}</span>
      <Octicon name={status.icon} className={status.color} />
    </UrlLink>
  );
}

/** The way to the repair thread of one PR; an ended one stays until its thread is archived. */
function RepairThread({ name, fix, starting }: { name: string; fix: PrFix | null; starting: boolean }) {
  const navigate = useBbNavigate();
  const open = () => {
    if (fix !== null) navigate.toThread(fix.threadId);
  };
  if (starting || fix?.state === "working")
    return (
      <IconAction
        label="Чинится"
        name={`Чинится: ${name}`}
        hint="Открыть тред починки"
        className="text-muted-foreground"
        // The thread at hand is the one before until the new one is known.
        disabled={starting}
        onClick={open}
      >
        <ActivityMotion motion="spin" icon="Spinner" className="size-4" aria-hidden />
      </IconAction>
    );
  if (fix === null) return null;
  if (fix.state === "waiting")
    return (
      <IconAction
        label="Ждёт ответа"
        name={`Ждёт ответа: ${name}`}
        hint="Тред починки ждёт вашего ответа"
        className="text-foreground"
        showLabel
        onClick={open}
      >
        <Icon name="MessageSquare" className="size-4" />
      </IconAction>
    );
  const failed = fix.state === "failed";
  return (
    <IconAction
      label="Тред"
      name={`Тред починки${failed ? ", остановился с ошибкой" : ""}: ${name}`}
      hint={failed ? "Починка остановилась с ошибкой" : "Открыть тред починки"}
      className={failed ? "text-destructive hover:text-destructive" : "text-muted-foreground"}
      onClick={open}
    >
      <Icon name="MessageSquare" className="size-4" />
    </IconAction>
  );
}

function PullRequestRow({
  pr,
  now,
  fix,
  project,
  starting,
  onStart,
}: {
  pr: PullRequest;
  now: number;
  fix: PrFix | null;
  /** The bb project a repair opens in; null when none is set for the repository. */
  project: string | null;
  starting: boolean;
  onStart: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const repairing = starting || fix?.state === "working" || fix?.state === "waiting";
  const cell = { pr, project, onRepair: repairing ? null : onStart };
  const checks = CHECKS[pr.checks];
  const review = REVIEW[pr.review];
  const conflict = pr.conflicts ? conflictWith(pr.base) : null;
  const primary = conflict ?? (pr.checks === "failing" ? checks
    : pr.review === "changes-requested" ? review
    : pr.checks === "pending" ? checks : review ?? checks);
  const state = pr.draft ? "Черновик" : "Открыт";
  return (
    <li className="today-pr flex flex-wrap items-center pr-4 hover:bg-state-hover">
      <UrlLink
        href={pr.url}
        className="flex min-w-0 flex-1 items-center gap-4 py-3.5 pl-6 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span role="img" aria-label={state} title={state} className="shrink-0">
          <Octicon
            name={pr.draft ? "git-pull-request-draft" : "git-pull-request"}
            className={pr.draft ? "text-muted-foreground" : "text-success"}
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium leading-6">{pr.title}</span>
          <span className="mt-0.5 block truncate text-xs leading-5 text-muted-foreground" title={pr.repo}>
            {prName(pr)} → {pr.base} · {ago(pr.updatedAt, now)}
          </span>
        </span>
      </UrlLink>
      <RepairThread name={prName(pr)} fix={fix} starting={starting} />
      {primary && <>
        <Button type="button" variant="ghost" size="sm" aria-expanded={expanded}
          aria-label={`Статусы ${prName(pr)} · ${primary.label}`} onClick={() => setExpanded(!expanded)}
          className="max-w-[45%] gap-1.5 text-xs">
          <Octicon name={primary.icon} className={primary.color} />
          <span className="truncate">{primary.label}</span>
          <Icon name={expanded ? "ChevronUp" : "ChevronDown"} className="size-3 text-muted-foreground" />
        </Button>
        <div className="today-pr-details">
          <Fold open={expanded}>
            <div className="flex flex-wrap justify-end gap-1 pb-2">
              {conflict && <StatusCell status={conflict} {...cell} />}
              {checks && <StatusCell status={checks} {...cell} />}
              {review && <StatusCell status={review} {...cell} />}
            </div>
          </Fold>
        </div>
      </>}
    </li>
  );
}

interface RepoEntry {
  repo: string;
  /** The short name, or `owner/name` when two owners have a repository of that name. */
  label: string;
  /** Open pull requests in it. */
  count: number;
  hidden: boolean;
}

/** Every repository with an open PR, plus hidden ones that have none, by name. */
export function repoEntries(data: Pick<PullRequests, "prs" | "hiddenRepos">): RepoEntry[] {
  const counts = new Map<string, number>(data.hiddenRepos.map((repo) => [repo, 0]));
  for (const pr of data.prs) counts.set(pr.repo, (counts.get(pr.repo) ?? 0) + 1);
  const hidden = new Set(data.hiddenRepos);
  const sameName = new Map<string, number>();
  for (const repo of counts.keys()) sameName.set(shortName(repo), (sameName.get(shortName(repo)) ?? 0) + 1);
  return [...counts]
    .map(([repo, count]) => ({
      repo,
      label: (sameName.get(shortName(repo)) ?? 0) > 1 ? repo : shortName(repo),
      count,
      hidden: hidden.has(repo),
    }))
    .sort((a, b) => shortName(a.repo).localeCompare(shortName(b.repo)) || a.repo.localeCompare(b.repo));
}

/** The dropdown: one row per repository, its eye shows or hides that repository's PRs. */
function RepoFilter({
  repos,
  onToggle,
}: {
  repos: RepoEntry[];
  onToggle: (repo: string, hidden: boolean) => void;
}) {
  const hiddenCount = repos.filter((entry) => entry.hidden).length;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" disabled={repos.length === 0}>
          <Icon name="Filter" className="size-4" />
          Репозитории
          {hiddenCount > 0 ? <span className="text-muted-foreground">· скрыто {hiddenCount}</span> : null}
          <Icon name="ChevronDown" className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" mobileTitle="Репозитории" className="min-w-64 max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel>Показывать PR из</DropdownMenuLabel>
        {repos.map((entry) => (
          <DropdownMenuItem
            key={entry.repo}
            role="menuitemcheckbox"
            aria-checked={!entry.hidden}
            title={entry.repo}
            className="gap-3 pointer-coarse:min-h-11"
            // The menu stays open: several repositories are usually switched in one go.
            onSelect={(event) => {
              event.preventDefault();
              onToggle(entry.repo, !entry.hidden);
            }}
          >
            <Icon
              name={entry.hidden ? "EyeOff" : "Eye"}
              className={cn("size-4 shrink-0", entry.hidden && "text-muted-foreground")}
            />
            <span className={cn("min-w-0 flex-1 truncate", entry.hidden && "text-muted-foreground")}>
              {entry.label}
            </span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{entry.count}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function summary(data: PullRequests | null, shown: number): string | null {
  if (data === null) return null;
  if (data.fetchedAt === null) return "Открытые PR от вашего имени";
  const filtered = data.prs.length - shown;
  const count = data.total > data.prs.length ? `Показано ${shown} из ${data.total}` : `${shown} открыто`;
  return `${count}${filtered > 0 ? ` · ${filtered} скрыто` : ""} · обновлено в ${clock.format(data.fetchedAt)}`;
}

export function PullRequestsCard({ className }: { className?: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const force = useRef(false);
  const { data, error, reload, setData } = useLoad(() =>
    rpc.call("prs_list", { refresh: force.current }),
  );
  // Filter writes still on their way; reads wait for the last one.
  const writes = useRef(0);
  useRealtime("prs-changed", () => {
    if (writes.current === 0) void reload();
  });
  const [refreshing, setRefreshing] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [starting, setStarting] = useState<ReadonlySet<string>>(new Set());
  const [fixError, setFixError] = useState<string | null>(null);

  const repairing = data?.fixes.some((fix) => fix.state === "working" || fix.state === "waiting") ?? false;
  useEffect(() => {
    if (!repairing) return;
    const timer = setInterval(() => {
      if (writes.current === 0) void reload();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [repairing, reload]);

  const startFix = async (pr: PullRequest) => {
    setStarting((current) => new Set(current).add(pr.url));
    setFixError(null);
    try {
      const { fix } = await rpc.call("prs_fix", { url: pr.url });
      setData(
        (current) =>
          current && { ...current, fixes: [...current.fixes.filter((item) => item.url !== fix.url), fix] },
      );
      // A read that was under way is dropped by the change above.
      void reload();
    } catch (cause) {
      setFixError(message(cause));
    } finally {
      setStarting((current) => new Set([...current].filter((url) => url !== pr.url)));
    }
  };

  const refresh = async () => {
    force.current = true;
    setFixError(null);
    setRefreshing(true);
    await reload();
    force.current = false;
    setRefreshing(false);
  };

  const toggleRepo = (repo: string, hidden: boolean) => {
    // The list changes at once. A read in between would undo a later toggle, so the
    // server's state is read once, after the last write settles.
    setData((current) => {
      if (current === null) return current;
      const rest = current.hiddenRepos.filter((name) => name !== repo);
      return { ...current, hiddenRepos: hidden ? [...rest, repo] : rest };
    });
    setSaveError(null);
    writes.current += 1;
    rpc
      .call("prs_set_repo_hidden", { repo, hidden })
      .then(
        () => null,
        (cause: unknown) => message(cause),
      )
      .then((failure) => {
        writes.current -= 1;
        if (failure !== null) setSaveError(failure);
        if (writes.current === 0) void reload();
      });
  };

  const hidden = new Set(data?.hiddenRepos ?? []);
  const shown = (data?.prs ?? []).filter((pr) => !hidden.has(pr.repo));
  const problem = error ?? data?.error ?? null;
  const now = Date.now();
  return (
    <Section
      title="Мои PR"
      note={summary(data, shown.length)}
      className={className}
      actions={
        <>
          <RepoFilter repos={data === null ? [] : repoEntries(data)} onToggle={toggleRepo} />
          <Button variant="ghost" size="sm" disabled={refreshing} onClick={() => void refresh()}>
            <Icon name="ArrowReloadHorizontal" className="size-4" />
            Обновить
          </Button>
        </>
      }
    >
      {problem === null ? null : <Problem>Не удалось прочитать PR: {problem}</Problem>}
      {saveError === null ? null : <Problem>Не удалось сохранить фильтр: {saveError}</Problem>}
      {fixError === null ? null : <Problem>Не удалось начать починку: {fixError}</Problem>}
      {data === null ? (
        error === null ? (
          <Placeholder>Загружаю…</Placeholder>
        ) : null
      ) : data.prs.length === 0 ? (
        data.error === null ? (
          <Placeholder>Открытых PR нет.</Placeholder>
        ) : null
      ) : shown.length === 0 ? (
        <Placeholder>
          {data.total > data.prs.length
            ? `Все ${data.prs.length} прочитанных PR из ${data.total} — в скрытых репозиториях.`
            : "Все открытые PR — в скрытых репозиториях."}
        </Placeholder>
      ) : (
        // The rows run edge to edge inside the card.
        <ul className="today-prs -mx-6 -mb-6 divide-y divide-border overflow-hidden rounded-b-xl border-t border-border">
          {shown.map((pr) => (
            <PullRequestRow
              key={pr.url}
              pr={pr}
              now={now}
              fix={data.fixes.find((fix) => fix.url === pr.url) ?? null}
              project={data.fixProjects[pr.repo] ?? null}
              starting={starting.has(pr.url)}
              onStart={() => void startFix(pr)}
            />
          ))}
        </ul>
      )}
    </Section>
  );
}
