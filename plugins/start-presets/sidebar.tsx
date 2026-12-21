// Everything the plugin adds to bb's sidebar list.
import { useMemo } from "react";
import { experimental_useSidebarThreads } from "@get-bb/plugin-sdk/app";
import { countActivity, markAsking, rowActivity } from "./activity";
import { useAsking } from "./asking";
import { Dots, GroupActivity } from "./dots";
import { useFullWidthDrawer } from "./drawer";
import { useFoldOnClick } from "./fold";
import { useFullTitle } from "./full-title";
import { Recent, RECENT_CSS } from "./recent-view";
import { Shelf } from "./shelf";
import { Inside, useSidebarDom } from "./sidebar-dom";
import { ThreadBadges, useChatGit } from "./thread-badges";
import { THREADS } from "./threads-group";
import { THREADS_CSS, ThreadsGroup } from "./threads-group-view";

// bb's own status glyphs, on a header's right edge and on a thread row, give way to the dots;
// the header's glyph keeps its slot, so the row's buttons stay put on a phone.
// The map of a thread open in split (the crispEdges svg) says something else and stays.
// A row's right slot folds while it has nothing to show, so the project name reaches the edge;
// under the mouse the slot is back and bb's buttons take the badges' place.
// The header's fold arrow sits right after the project name, before the status dots, and is always visible.
// bb puts data-sidebar-rename-row on the whole Pinned group too; a thread row holds the link two levels down.
const ROW = "[data-sidebar-rename-row]:has(> * > a[data-sidebar-thread-id])";
const ACTIVE_ROW = ":is(:hover, :has(:focus-visible), :has([data-sidebar-hover-actions-open=true]))";
const EMPTY_SLOT = (row: string) => `:is(
  ${ROW}${row} > [data-sidebar-thread-trailing]:has(.bb-sidebar-hover-actions-fade):not(:has([data-sidebar-thread-trailing-indicator])),
  ${ROW}:has([data-start-presets-dots])${row} > [data-sidebar-thread-trailing]:has(.bb-sidebar-hover-actions-fade):not(:has(svg[shape-rendering="crispEdges"]))
)`;
const CSS = `
[data-sidebar="group-label"]:has(> span:first-child > button[aria-expanded]) { cursor: pointer; }
[data-sidebar="group-label"] > span:first-child > button[aria-expanded] { width: 28px; height: 28px; opacity: 1; pointer-events: auto; }
@keyframes start-presets-pulse { 50% { opacity: .35; } }
[data-start-presets-dots] { display: inline-flex; flex-shrink: 0; align-items: center; gap: 4px; }
[data-sidebar="group-label"] [data-start-presets-dots] { margin-left: 4px; }
${ROW} [data-start-presets-dots] { margin-left: 6px; }
[data-start-presets-cluster] { flex-shrink: 0; }
span[data-start-presets-cluster] { display:inline-grid; place-items:center; width:12px; height:12px; border-radius:50%; font:bold 10px/1 system-ui; color:#fff; }
[data-start-presets-total] { display:inline-flex; align-items:center; gap:3px; font-size:11px; font-weight:550; font-variant-numeric:tabular-nums; color:var(--foreground); }
[data-start-presets-summary] { display:inline-flex; flex-shrink:0; align-items:center; min-height:26px; border-radius:6px; cursor:pointer; padding-right:4px; }
[data-start-presets-summary]:is(:hover,:focus-visible,[aria-expanded=true]) { background:var(--sidebar-accent); }
[data-start-presets-summary] [data-start-presets-dots] { gap:5px; margin-left:2px; }
[data-start-presets-summary] [data-start-presets-total] { gap:2px; }
@media (pointer:fine) {
  [data-sidebar="group-label"] > span:first-child:has([data-start-presets-summary]) > button[aria-expanded] { width:20px; }
}
@media (pointer:coarse) { [data-start-presets-summary] { min-height:42px; min-width:42px; justify-content:center; } }
[data-start-presets-count] { flex-shrink: 0; color: var(--muted-foreground); font-variant-numeric: tabular-nums; }
[data-start-presets-cluster="working"] { animation: start-presets-pulse 1.4s ease-in-out infinite; }
[data-sidebar="group-label"]:has([data-start-presets-dots]) [data-sidebar-collapsed-activity-edge] { visibility: hidden; }
${ROW}:has([data-start-presets-dots]) [data-sidebar-thread-trailing-indicator]:not(:has(svg[shape-rendering="crispEdges"])) { display: none; }
${EMPTY_SLOT("")} { width: 0; overflow: hidden; }
@media (hover: hover) {
  ${EMPTY_SLOT(ACTIVE_ROW)} { width: auto; overflow: visible; }
  ${ROW}${ACTIVE_ROW} [data-start-presets-badges] { display: none; }
}
${ROW} [data-start-presets-badges] { margin-left: auto; }
/* bb keeps room for its hover buttons on a row with folded children even while they are hidden. */
${ROW}:not(${ACTIVE_ROW}) > :has(> a[data-sidebar-thread-id]) { padding-right: 0; }
[data-start-presets-badges] { position: relative; display: inline-flex; flex-shrink: 0; align-items: center; gap: 5px; pointer-events: none; font-size: 11px; line-height: 1; color: var(--muted-foreground); }
[data-start-presets-project] { max-width: 84px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 1.3; }
[data-start-presets-line] { display: flex; align-items: center; gap: 6px; height: 20px; padding: 0 8px; color: var(--muted-foreground); }
[data-start-presets-line] > hr { flex: 1; margin: 0; border: 0; border-top: 1px solid var(--border); }
[data-start-presets-line] > button { display: inline-flex; align-items: center; gap: 4px; height: 20px; margin-left: -4px; padding: 0 4px; border-radius: 4px; font-size: 11px; cursor: pointer; }
[data-start-presets-line] > button:hover { color: var(--foreground); }
[data-start-presets-line] > button:focus-visible { outline: 1px solid var(--ring); }
[data-start-presets-shelved] > span:first-child > [data-start-presets-line] { margin-bottom: 12px; }
[data-start-presets-shelved="closed"]:has(+ [data-start-presets-shelved="closed"]) { margin-bottom: 0 !important; }
[data-start-presets-shelved="closed"] > span:first-child > [data-start-presets-line] { margin-bottom: 0; }
[data-start-presets-shelved="closed"] > [data-sidebar-project-id] { height: 0; overflow: hidden; visibility: hidden; }
@media (pointer: coarse) {
  [data-sidebar="group-label"] > span:first-child > button[aria-expanded],
  [data-start-presets-threads] button { width: 36px; height: 36px; }
  [data-start-presets-threads] [data-sidebar="group-label"], [data-start-presets-line], [data-start-presets-line] > button { min-height: 36px; }
  [data-start-presets-line] > button { font-size: 13px; padding-inline: 8px; }
}
@media (prefers-reduced-motion: reduce) { [data-start-presets-cluster] { animation: none !important; } }
/* On a phone the sidebar covers the whole screen instead of leaving a strip of the chat; drawer.ts matches bb's motion to it. */
@media (max-width: 767px) { [style*="--sidebar-width-mobile"] { --sidebar-width-mobile: 100vw !important; } }
`;

export function Sidebar() {
  const { threads: listed, projects } = experimental_useSidebarThreads();
  const asking = useAsking(listed);
  const threads = useMemo(() => markAsking(listed, asking), [listed, asking]);
  const dom = useSidebarDom();
  useFoldOnClick();
  useFullTitle();
  useFullWidthDrawer();
  const git = useChatGit(threads);
  const threadById = useMemo(() => new Map(threads.map((thread) => [thread.id, thread])), [threads]);
  const names = new Map(projects.filter((project) => !project.isPersonal).map((project) => [project.id, project.name]));
  const members = new Map<string, typeof threads>();
  const activity = countActivity(threads, new Set(projects.filter((project) => project.isPersonal).map((project) => project.id)), members);
  const personal = projects.find((project) => project.isPersonal);
  // Grouped by project, bb draws Threads only when it has a thread to list; grouped otherwise there are no project groups.
  const isThreadsDropped = !dom.groups.has(THREADS) && [...dom.groups.keys()].some((key) => key.startsWith("project:"));
  const pinned = threads.filter((thread) => thread.isPinned && !thread.isHidden && !thread.isArchived).length;
  const rows = rowActivity(threads, (id) => dom.rows.has(id));
  return (
    <>
      <style>{CSS + THREADS_CSS + RECENT_CSS}</style>
      {[...dom.headers].map(([key, header]) => {
        const counts = activity.get(key);
        return counts === undefined ? null : (
          <Inside key={key} parent={header} at="end">
            <GroupActivity activity={counts} threads={members.get(key) ?? []} />
          </Inside>
        );
      })}
      {dom.pinnedArrow === null || pinned === 0 ? null : (
        <Inside parent={dom.pinnedArrow} at="before">
          <span data-start-presets-count="">({pinned})</span>
        </Inside>
      )}
      {[...dom.rows].map(([id, row]) => {
        const thread = threadById.get(id);
        return thread === undefined ? null : (
          <ThreadBadges key={id} row={row} project={thread.isPinned ? names.get(thread.projectId) : undefined} git={git[id]} />
        );
      })}
      {[...dom.titles].map(([id, title]) => {
        const counts = rows.get(id);
        return counts === undefined ? null : (
          <Inside key={id} parent={title} at="end">
            <Dots activity={counts} />
          </Inside>
        );
      })}
      {dom.list === null ? null : <Recent list={dom.list} asking={asking} />}
      <Shelf groups={dom.groups} activity={activity} />
      {personal !== undefined && isThreadsDropped ? (
        <ThreadsGroup projectId={personal.id} groups={dom.groups} />
      ) : null}
    </>
  );
}
