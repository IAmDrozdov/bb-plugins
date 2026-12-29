// What the game mode offers to let go: threads with what they run, stands, apps and bb's own window.
import type { App, Container, Job } from "./host-contract";
import { isLeftBusy } from "./pauser";
import type { Mode, ReliefItem } from "./schema";

export interface ThreadPlace {
  id: string;
  title: string;
  parentId: string | null;
  branch: string | null;
  /** Its folder when nobody else works there: a worktree. */
  worktree: string | null;
  createdAt: number;
  /** Its turn is over, but it waits for a background command, an agent, a queued message or the user's answer. */
  waits: boolean;
}
export interface Stand {
  name: string;
  containers: Container[];
  /** Threads it belongs to, by its folder or by the number of the task in its name. */
  threads: ThreadPlace[];
}

const NUMBERED = /^([a-z][a-z0-9]*?)[-_]?(\d{2,})(?=$|[-_.])/i;

/** Containers that were started together: a compose project, a task's number, or the name they share. */
function groupName(container: Container, all: Container[]): string {
  if (container.project !== null) return container.project;
  const numbered = NUMBERED.exec(container.name);
  if (numbered !== null) return numbered[0];
  const shared = /^(.+)[-_][^-_]+$/.exec(container.name)?.[1];
  return shared !== undefined && all.some((other) => other !== container && other.project === null && /^[-_]/.test(other.name.slice(shared.length)) && other.name.startsWith(shared)) ? shared : container.name;
}

/** `task101` and `[TASK-101] …` speak of one task; `task10` and `TASK-101` do not. */
export function namesTask(stand: string, text: string | null): boolean {
  const numbered = NUMBERED.exec(stand);
  return numbered !== null && text !== null && new RegExp(`(?:^|[^a-z0-9])${numbered[1]}[-_ ]?${numbered[2]}(?!\\d)`, "i").test(text);
}
const isInside = (folder: string | null, root: string | null) => folder !== null && root !== null && (folder === root || folder.startsWith(`${root}/`));

export function findStands(containers: Container[], threads: ThreadPlace[]): Stand[] {
  const groups = new Map<string, Container[]>();
  for (const container of containers) {
    const name = groupName(container, containers);
    groups.set(name, [...(groups.get(name) ?? []), container]);
  }
  return [...groups].map(([name, members]) => ({
    name,
    containers: members,
    threads: threads.filter((thread) => members.some((member) => isInside(member.folder, thread.worktree)) || namesTask(name, thread.title) || namesTask(name, thread.branch)),
  }));
}

export const threadItem = (id: string) => `thread:${id}`;
export const standItem = (name: string) => `stand:${name}`;
export const appItem = (id: string) => `app:${id}`;
export const WINDOW = "window";

export interface ItemsInput {
  running: string[];
  jobs: Job[];
  threads: ReadonlyMap<string, ThreadPlace>;
  stands: Stand[];
  apps: App[];
  window: number[];
  busyCpu: number;
  /** What the mode has already changed. */
  taken: ReadonlySet<string>;
  /** Threads on pause. One that left busy processes can have them slowed; the pause itself is not the mode's to change. */
  paused: ReadonlySet<string>;
  /** What the user last chose for an app. */
  choice: (id: string) => Mode | null;
}

export function buildItems({ running, jobs, threads, stands, apps, window, busyCpu, taken, paused, choice }: ItemsInput): ReliefItem[] {
  const lively = new Set(jobs.filter((job) => paused.has(job.threadId) && isLeftBusy(job, busyCpu)).map((job) => job.threadId));
  const isTaken = (id: string) => taken.has(threadItem(id)) || (paused.has(id) && !lively.has(id));
  const own = jobs.filter((job) => (job.kind === "agent" || job.kind === "job") && threads.has(job.threadId) && !isTaken(job.threadId));
  const working = new Set([...running.filter((id) => threads.has(id) && !isTaken(id)), ...own.filter((job) => threads.get(job.threadId)!.waits).map((job) => job.threadId), ...own.filter((job) => isLeftBusy(job, busyCpu)).map((job) => job.threadId)]);
  const listed = new Set([...working, ...own.map((job) => job.threadId)]);
  const blank = { depth: 0, working: false, stands: [], owner: null, pids: [], cpu: 0, mem: 0 };
  const total = (of: Stand[], what: "cpu" | "mem") => of.flatMap((stand) => stand.containers).reduce((sum, container) => sum + container[what], 0);

  const items: ReliefItem[] = [];
  if (!taken.has(WINDOW)) items.push({ ...blank, id: WINDOW, kind: "window", title: "Анимация в окне bb", can: ["keep", "soft"], presets: { work: "soft", game: "soft" }, pids: window });

  const above = (id: string) => {
    let at = threads.get(id)?.parentId ?? null;
    for (let step = 0; at !== null && !listed.has(at) && step < 50; step++) at = threads.get(at)?.parentId ?? null;
    return at !== null && listed.has(at) && at !== id ? at : null;
  };
  const place = (parent: string | null, depth: number) => {
    const level = [...listed].filter((id) => above(id) === parent).sort((a, b) => Number(working.has(b)) - Number(working.has(a)) || threads.get(a)!.title.localeCompare(threads.get(b)!.title, "ru"));
    for (const id of level) {
      const mine = stands.filter((stand) => stand.threads.some((thread) => thread.id === id) && !taken.has(standItem(stand.name)));
      const works = working.has(id);
      items.push({
        ...blank,
        id: threadItem(id),
        kind: "thread",
        title: threads.get(id)!.title,
        depth,
        working: works,
        stands: mine.map((stand) => ({ name: stand.name, containers: stand.containers.length })),
        // What works goes on; what has finished only holds memory, so there is nothing to slow.
        can: paused.has(id) ? ["keep", "soft"] : works ? ["keep", "soft", "stop"] : ["keep", "stop"],
        presets: { work: works ? "soft" : "stop", game: paused.has(id) ? "soft" : "stop" },
        // A quiet server that a finished thread left behind stays when its agent is unloaded.
        pids: own.filter((job) => job.threadId === id && (works || job.kind === "agent")).flatMap((job) => job.pids),
        // A stand that two threads share is counted once, at the first of them.
        ...(([first]) => ({ cpu: first ? total(first, "cpu") : 0, mem: first ? total(first, "mem") : 0 }))([mine.filter((stand) => stand.threads.find((thread) => listed.has(thread.id))?.id === id)]),
      });
      place(id, depth + 1);
    }
  };
  place(null, 0);

  for (const stand of stands) {
    if (taken.has(standItem(stand.name)) || stand.threads.some((thread) => listed.has(thread.id) || isTaken(thread.id))) continue;
    // Its thread has no process now, but goes on as soon as it gets its answer or its message.
    const waiting = stand.threads.find((thread) => thread.waits);
    items.push({
      ...blank,
      id: standItem(stand.name),
      kind: "stand",
      title: stand.name,
      working: waiting !== undefined,
      stands: [{ name: stand.name, containers: stand.containers.length }],
      owner: (waiting ?? stand.threads[0])?.title ?? null,
      can: ["keep", "stop"],
      presets: { work: waiting === undefined ? "stop" : "keep", game: "stop" },
      cpu: total([stand], "cpu"),
      mem: total([stand], "mem"),
    });
  }

  for (const app of apps) {
    const id = appItem(app.id);
    if (taken.has(id)) continue;
    const chosen = choice(id) === "stop" ? "stop" : "keep";
    items.push({ ...blank, id, kind: "app", title: app.name, can: ["keep", "stop"], presets: { work: chosen, game: chosen }, pids: app.pids });
  }
  return items;
}

/** The stands to stop with these threads: a stand somebody else still works with stays. */
export function standsToStop(stands: Stand[], stopping: ReadonlySet<string>, listed: ReadonlySet<string>): Stand[] {
  return stands.filter((stand) => {
    const users = stand.threads.filter((thread) => thread.waits || listed.has(thread.id) || stopping.has(thread.id));
    return users.length > 0 && users.every((thread) => stopping.has(thread.id));
  });
}
