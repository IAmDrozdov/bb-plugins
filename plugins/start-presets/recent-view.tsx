// The Recent button above bb's thread list: every thread that worked in the last day, archived ones too.
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import {
  experimental_Icon as Icon,
  experimental_ThreadActionsContextMenu as ThreadContextMenu,
  experimental_useSidebarThreads,
  useBbNavigate,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { markAsking, markReady, rowActivity } from "./activity";
import { Dots } from "./dots";
import { ago, needsOlderArchived, recentThreads } from "./recent";
import { Inside } from "./sidebar-dom";

const OPEN_KEY = "start-presets:recent-open";
const TICK_MS = 30_000;

export const RECENT_CSS = `
[data-start-presets-recent] { display: flex; flex-shrink: 0; flex-direction: column; max-height: 50%; margin-top: -6px; padding: 0 8px; }
[data-start-presets-recent] > ul { flex: 1; min-height: 0; margin: 0; padding: 0; overflow-y: auto; list-style: none; }
[data-start-presets-recent] :is(button, a) { display: flex; flex-shrink: 0; align-items: center; gap: 8px; width: 100%; height: var(--bb-sidebar-row-height); padding: 0 8px; border-radius: 6px; color: var(--sidebar-foreground); font-size: 13px; text-align: left; cursor: pointer; }
[data-start-presets-recent] :is(button, a):hover { background: var(--sidebar-accent); }
[data-start-presets-recent] :is(button, a):focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
[data-start-presets-recent] > button > svg { flex-shrink: 0; width: 16px; height: 16px; }
[data-start-presets-recent] > button > svg:last-child { width: 12px; height: 12px; margin-left: auto; color: var(--subtle-foreground); }
[data-start-presets-recent] > button[aria-expanded="true"] > svg:last-child { transform: rotate(90deg); }
@media (hover: hover) { [data-start-presets-recent] > button:not(:hover, :focus-visible) > svg:last-child { opacity: 0; } }
@media (max-width: 767px) and (pointer: coarse) { [data-start-presets-recent] :is(button, a) { height: var(--bb-sidebar-row-height-coarse); } }
[data-start-presets-recent]:has(> ul) { padding-bottom: 4px; border-bottom: 1px solid var(--border); }
[data-start-presets-recent-title] { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-start-presets-recent-archived] [data-start-presets-recent-title] { color: var(--subtle-foreground); }
[data-start-presets-recent] [data-start-presets-badges] svg { width: 13px; height: 13px; }
[data-start-presets-recent] li [data-start-presets-dots] { margin-left: -2px; }
[data-start-presets-recent] li [data-start-presets-badges] { margin-left: auto; }
[data-start-presets-recent-ago] { min-width: 24px; text-align: right; font-variant-numeric: tabular-nums; }
[data-start-presets-recent-note] { padding: 2px 8px 6px; color: var(--subtle-foreground); font-size: 12px; }
`;

/** The time, read again every half a minute: enough for ages that count in minutes. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function clock(at: number, now: number): string {
  const time = new Date(at).toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });
  return new Date(at).getDate() === new Date(now).getDate() ? `в ${time}` : `вчера в ${time}`;
}

function Row({ thread, at, now, project, children }: { thread: PluginSidebarThread; at: number; now: number; project: string | undefined; children: ReactNode }) {
  const navigate = useBbNavigate();
  // bb routes plain links only in its own markup; here one would reload the app.
  const open = (event: MouseEvent) => {
    if (event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate.toThread(thread.id, { split: event.metaKey || event.ctrlKey });
  };
  const facts = [project, thread.isArchived ? "в архиве" : "не в архиве", `последний ход ${clock(at, now)}`];
  return (
    <li>
      <ThreadContextMenu thread={thread}>
        <a
          href={thread.href}
          draggable={false}
          onClick={open}
          title={`${thread.displayTitle}\n${facts.filter(Boolean).join(" · ")}`}
          data-start-presets-recent-archived={thread.isArchived ? "" : undefined}
        >
          <span data-start-presets-recent-title="">{thread.displayTitle}</span>
          {children}
          <span data-start-presets-badges="">
            {project === undefined ? null : <span data-start-presets-project="">{project}</span>}
            {thread.isArchived ? <Icon name="Archive" aria-label="в архиве" /> : null}
            <span data-start-presets-recent-ago="">{ago(at, now)}</span>
          </span>
        </a>
      </ThreadContextMenu>
    </li>
  );
}

interface Marks {
  asking: ReadonlySet<string>;
  ready: ReadonlySet<string>;
}

function RecentList({ asking, ready }: Marks) {
  const { threads, projects, status, experimental_archived: archived } = experimental_useSidebarThreads({
    experimental_lifecycles: ["active", "archived"],
  });
  const now = useNow();

  const wantsMore =
    archived !== null &&
    archived.status === "ready" &&
    archived.hasNextPage &&
    !archived.isFetchingNextPage &&
    !archived.isFetchNextPageError &&
    needsOlderArchived(threads, now);
  useEffect(() => {
    if (wantsMore) void archived?.fetchNextPage();
  }, [wantsMore, archived]);

  const recent = recentThreads(threads, now);
  const rows = rowActivity(markReady(markAsking(threads, asking), ready), () => true);
  const names = new Map(projects.filter((project) => !project.isPersonal).map((project) => [project.id, project.name]));
  const isFailed = status === "error" || archived?.status === "error" || archived?.isFetchNextPageError === true;
  const isLoading = !isFailed && (status === "loading" || archived?.status === "loading");
  return (
    <>
      <ul>
        {recent.map(({ thread, at }) => {
          const counts = rows.get(thread.id);
          return (
            <Row key={thread.id} thread={thread} at={at} now={now} project={names.get(thread.projectId)}>
              {counts === undefined ? null : <Dots activity={counts} />}
            </Row>
          );
        })}
      </ul>
      {isFailed ? (
        <div role="alert" data-start-presets-recent-note="">Не все треды загрузились</div>
      ) : isLoading ? (
        <div data-start-presets-recent-note="">Loading…</div>
      ) : recent.length === 0 ? (
        <div data-start-presets-recent-note="">No threads in the last 24 hours</div>
      ) : null}
    </>
  );
}

/** `list` is the box bb's thread list scrolls in; the button goes right above it. */
export function Recent({ list, asking, ready }: Marks & { list: HTMLElement }) {
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) === "true");
  const toggle = () => {
    localStorage.setItem(OPEN_KEY, String(!open));
    setOpen(!open);
  };
  return (
    <Inside parent={list} at="before">
      <div data-start-presets-recent="">
        <button type="button" aria-expanded={open} title="Треды за последние 24 часа, вместе с архивными" onClick={toggle}>
          <Icon name="Clock" aria-hidden />
          Recent
          <Icon name="ChevronRight" aria-hidden />
        </button>
        {open ? <RecentList asking={asking} ready={ready} /> : null}
      </div>
    </Inside>
  );
}
