// What an agent asks the user to do, out of the way: a small mark at the top right of the thread, like the code map of an editor.
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { LinkCatcher } from "./link-tab";
import { AnimatedHeight } from "./motion";
import type { State } from "./server";
import { useBrowsers } from "./use-browsers";
import { useStrings } from "./use-strings";

type Help = State["help"][number];

/** Threads that show the rail now. A narrow pane has none, and the row under the header takes over. */
const railed = new Map<string, number>();
const listeners = new Set<() => void>();
function countRail(threadId: string, by: 1 | -1) {
  railed.set(threadId, (railed.get(threadId) ?? 0) + by);
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function useToDos(threadId: string) {
  const { state, read, rpc } = useBrowsers();
  return { list: state?.help.filter((item) => item.threadId === threadId) ?? [], read, rpc };
}

function List({ list, read, rpc }: ReturnType<typeof useToDos>) {
  const navigate = useBbNavigate();
  const t = useStrings();
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const run = (item: Help, work: Promise<unknown>) => {
    setBusy(item.id);
    setNote(null);
    work.catch((error: unknown) => setNote(error instanceof Error ? error.message : String(error))).finally(() => (setBusy(null), read()));
  };
  return (
    <AnimatedHeight>
      <ul className="ab-todos">
        {list.map((item) => (
          <li key={item.id}>
            <p>{item.why}</p>
            <button type="button" className="ab-drop" disabled={busy !== null} aria-label={t.remove} title={t.removeHint} onClick={() => run(item, rpc.call("helpDrop", { id: item.id }))}>
              ×
            </button>
            <div>
              <button type="button" onClick={() => navigate.toPluginPanel("screen", { subPath: item.browser })}>
                {t.openScreen}
              </button>
              <button type="button" disabled={busy !== null} title={t.doneHint} onClick={() => run(item, rpc.call("helpDone", { id: item.id }))}>
                {t.done}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {note === null ? null : <p className="ab-note">{note}</p>}
    </AnimatedHeight>
  );
}

/** Beside the conversation: one short line per request, and the list on a click. */
export function RailToDos({ threadId, visible }: { threadId: string; visible: boolean }) {
  const todos = useToDos(threadId);
  const t = useStrings();
  const mark = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!visible) return;
    countRail(threadId, 1);
    return () => countRail(threadId, -1);
  }, [threadId, visible]);
  if (todos.list.length === 0) return null;
  // The button opens the card by itself, right after this.
  const place = () => {
    const { top, left } = mark.current!.getBoundingClientRect();
    card.current!.style.top = `${top}px`;
    card.current!.style.right = `${innerWidth - left + 8}px`;
  };
  return (
    <>
      <button ref={mark} type="button" className="ab-mark" popoverTarget={id} aria-expanded={open} aria-label={t.tasks(todos.list.length)} title={t.tasks(todos.list.length)} onClick={place}>
        {todos.list.slice(0, 6).map((item) => (
          <i key={item.id} />
        ))}
      </button>
      <div ref={card} id={id} popover="auto" className="ab-card" onToggle={(event) => setOpen(event.newState === "open")}>
        <List {...todos} />
      </div>
    </>
  );
}

/** The same on a phone and in a narrow pane: one line under the header that unfolds. */
function ToDosRow({ threadId }: { threadId: string }) {
  const hasRail = useSyncExternalStore(subscribe, () => (railed.get(threadId) ?? 0) > 0);
  const todos = useToDos(threadId);
  const t = useStrings();
  const [open, setOpen] = useState(false);
  const id = useId();
  if (hasRail || todos.list.length === 0) return null;
  return (
    <div className="ab-row">
      <button type="button" className="ab-row-head" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <i />
        {t.tasks(todos.list.length)}
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <AnimatedHeight collapsed={!open}>
        <div id={id}>
          <List {...todos} />
        </div>
      </AnimatedHeight>
    </div>
  );
}

/** Under the header of every thread, wide or narrow: so it also catches the links of the thread's messages. */
export function RowToDos({ threadId }: { threadId: string }) {
  return (
    <>
      <LinkCatcher key={threadId} threadId={threadId} />
      <ToDosRow threadId={threadId} />
    </>
  );
}
