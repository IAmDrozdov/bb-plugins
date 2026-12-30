// The panel's last row: a list of the models that can review the chat, and the button that starts them.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { toast } from "sonner";
import { experimental_useThread as useThread, useBbNavigate, useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import { levelName, parseReviewers, type Reviewer } from "./reviewers";
import type { reviewContract } from "./reviews";
import { stringsFor } from "./strings";

export const REVIEW_CSS = `
.composer-ai-review > :last-child { display: flex; align-items: center; gap: 6px; max-width: 100%; padding-inline-end: 6px; }
.composer-ai-row .composer-ai-models { display: flex; align-items: center; gap: 6px; min-width: 0; padding-inline: 8px 6px; font-weight: 500; cursor: pointer; }
.composer-ai-models > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.composer-ai-models > svg { flex: none; opacity: .6; }
.composer-ai-models:hover, .composer-ai-models[aria-expanded=true] { background: var(--state-hover); }
.composer-ai-row .composer-ai-go { flex: none; padding-inline: 12px; background: var(--foreground); color: var(--background); font-weight: 500; cursor: pointer; transition: opacity 180ms; }
.composer-ai-go:disabled { opacity: .35; cursor: default; }
.composer-ai-dot { flex: none; width: 7px; height: 7px; border-radius: 4px; background: #0a84ff; }
.composer-ai-menu {
  position: fixed; inset: auto; box-sizing: border-box; min-width: 200px; max-width: calc(100vw - 16px); margin: 0; padding: 4px; overflow-y: auto; border: 1px solid var(--border); border-radius: 12px;
  background: var(--popover, var(--background)); box-shadow: 0 10px 32px rgb(0 0 0 / .18); font-size: 13px; color: var(--foreground); opacity: 0; scale: .96; transform-origin: 100% 100%;
  transition: opacity 150ms, scale 200ms cubic-bezier(0.32, 0.72, 0, 1), display 200ms allow-discrete, overlay 200ms allow-discrete;
}
.composer-ai-menu:popover-open { opacity: 1; scale: 1; }
@starting-style { .composer-ai-menu:popover-open { opacity: 0; scale: .96; } }
.composer-ai-menu > button { display: grid; grid-template-columns: 14px minmax(0, 1fr) auto; align-items: center; gap: 8px; width: 100%; height: 32px; padding-inline: 8px; border-radius: 8px; text-align: start; cursor: pointer; }
.composer-ai-menu > button > .composer-ai-dot { justify-self: center; }
.composer-ai-menu > button > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.composer-ai-menu > button:is(:hover, :focus-visible) { background: var(--state-hover); outline: none; }
.composer-ai-menu small { margin-inline-start: 2px; font-size: 12px; color: var(--muted-foreground); }
.composer-ai-menu [aria-checked=false] > svg { visibility: hidden; }
.composer-ai-row :is(.composer-ai-models, .composer-ai-go):focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
@media (pointer: coarse) {
  .composer-ai-row :is(.composer-ai-models, .composer-ai-go) { position: relative; height: 32px; }
  :is(.composer-ai-models, .composer-ai-go)::after { content: ""; position: absolute; inset: -6px 0; }
  .composer-ai-menu > button { height: 44px; }
}
@media (prefers-reduced-motion: reduce) { .composer-ai-go, .composer-ai-menu { transition: none; } }
`;

const OFF_KEY = "small-input:reviewers-off";
/** The name of the key before the plugin was renamed: the choice made then still counts. */
const OLD_OFF_KEY = "composer-lines:reviewers-off";
/** What the user switched off, on this device. A reviewer new in the setting is on. */
function readOff(): string[] {
  try {
    const off: unknown = JSON.parse(localStorage.getItem(OFF_KEY) ?? localStorage.getItem(OLD_OFF_KEY) ?? "[]");
    return Array.isArray(off) ? off.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useReviewers(): { reviewers: Reviewer[]; error: string | null } {
  const { reviewers: text, language } = useSettings().values ?? {};
  return useMemo(() => {
    try {
      return { reviewers: parseReviewers(typeof text === "string" ? text : undefined, stringsFor(language)), error: null };
    } catch (error) {
      return { reviewers: [], error: message(error) };
    }
  }, [text, language]);
}

/** In place of the check mark while the review runs. It leaves by itself when the thread stops. */
function Running({ reviewer: { name, level }, threadId, onDone }: { reviewer: Reviewer; threadId: string; onDone: (threadId: string) => void }) {
  const navigate = useBbNavigate();
  const words = stringsFor(useSettings().values?.language);
  const { status, thread } = useThread(threadId);
  const done = status === "notFound" || thread?.status === "idle" || thread?.status === "error";
  useEffect(() => {
    if (done) onDone(threadId);
  }, [done, threadId, onDone]);
  return (
    <button type="button" role="menuitem" tabIndex={-1} aria-label={words.openReview(name)} onClick={() => navigate.toThread(threadId)}>
      <i className="composer-ai-dot" />
      <span>
        {name} <small>{levelName(level)}</small>
      </span>
      <small>{words.runningLink}</small>
    </button>
  );
}

/** The list opens over everything, up from its button. A press outside, Escape and the focus elsewhere close it, the panel stays. */
function useMenu(panelOpen: boolean) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const byKeyboard = useRef(false);
  /** The line with the focus, -1 for none. */
  const focused = useRef(-1);
  useEffect(() => {
    if (!panelOpen) setOpen(false);
  }, [panelOpen]);
  useLayoutEffect(() => {
    const [list, button] = [menu.current, trigger.current];
    if (!open || !list || !button) return;
    list.showPopover?.();
    const at = button.getBoundingClientRect();
    list.style.bottom = `${innerHeight - at.top + 6}px`;
    list.style.maxHeight = `${at.top - 16}px`;
    // The old place would narrow it.
    list.style.left = "0";
    list.style.left = `${Math.max(8, at.right - list.offsetWidth)}px`;
    const items = () => [...list.querySelectorAll("button")];
    const close = () => setOpen(false);
    const leave = ({ type, target }: Event) => {
      if (type === "focusin") focused.current = items().indexOf(target as HTMLButtonElement);
      if (target instanceof Node && !list.contains(target) && !button.contains(target)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab" && list.contains(document.activeElement)) {
        // On from the button: the list is not a stop of its own.
        button.focus();
        return close();
      }
      const all = items();
      const now = all.indexOf(document.activeElement as HTMLButtonElement);
      const step = { ArrowDown: now + 1, ArrowUp: now < 0 ? -1 : now - 1, Home: 0, End: -1 }[event.key];
      if (event.key !== "Escape" && (step === undefined || !(event.target instanceof Node && (list.contains(event.target) || button.contains(event.target))))) return;
      // Neither the panel nor bb may take it for theirs.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (step !== undefined) return all.at(step % all.length)?.focus();
      close();
      button.focus();
    };
    window.addEventListener("pointerdown", leave, true);
    window.addEventListener("focusin", leave, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", close);
    if (byKeyboard.current) items()[0]?.focus();
    return () => {
      window.removeEventListener("pointerdown", leave, true);
      window.removeEventListener("focusin", leave, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", close);
      list.hidePopover?.();
      focused.current = -1;
    };
  }, [open]);
  useLayoutEffect(() => {
    // A check mark became a link or the other way round under the focus: it goes to the new one.
    if (open && focused.current >= 0 && document.activeElement === document.body) menu.current?.querySelectorAll("button")[focused.current]?.focus();
  });
  const onClick = useCallback((event: MouseEvent) => {
    byKeyboard.current = event.detail === 0;
    setOpen((now) => !now);
  }, []);
  return { trigger, menu, open, onClick };
}

interface Props {
  threadId: string;
  open: boolean;
  disabled: boolean;
}

export function Reviews({ threadId, open, disabled }: Props) {
  const rpc = useRpc<typeof reviewContract>();
  const { reviewers, error } = useReviewers();
  const words = stringsFor(useSettings().values?.language);
  const [off, setOff] = useState(readOff);
  const [running, setRunning] = useState<ReadonlyMap<string, string>>(new Map());
  const [starting, setStarting] = useState(false);
  const some = reviewers.length > 0;
  const menu = useMenu(open);

  useEffect(() => {
    if (!open || !some) return;
    // Another chat beside this one has the same choice.
    setOff(readOff());
    let live = true;
    rpc.call("running", { threadId }).then(
      ({ running }) => live && setRunning(new Map(running.map((review) => [review.id, review.threadId]))),
      () => undefined,
    );
    return () => void (live = false);
  }, [open, some, rpc, threadId]);

  const onDone = useCallback((stopped: string) => setRunning((now) => new Map([...now].filter(([, review]) => review !== stopped))), []);
  const turn = (id: string) => {
    const next = off.includes(id) ? off.filter((other) => other !== id) : [...off, id];
    setOff(next);
    localStorage.setItem(OFF_KEY, JSON.stringify(next));
  };
  const chosen = reviewers.filter(({ id }) => !off.includes(id) && !running.has(id));
  const start = async () => {
    setStarting(true);
    try {
      const { running, failed } = await rpc.call("start", { threadId, reviewers: chosen.map(({ id }) => id) });
      setRunning(new Map(running.map((review) => [review.id, review.threadId])));
      for (const { id, message } of failed) toast.error(words.reviewerNotStarted(reviewers.find((reviewer) => reviewer.id === id)?.name ?? id, message));
    } catch (reason) {
      toast.error(words.notStarted(message(reason)));
    } finally {
      setStarting(false);
    }
  };

  if (error !== null)
    return (
      <div className="composer-ai-row">
        <span>{words.review}</span>
        <span className="composer-ai-value">{words.settingWrong(error)}</span>
      </div>
    );
  if (!some) return null;
  const on = reviewers.filter(({ id }) => !off.includes(id));
  const summary = running.size > 0 ? words.runningCount(running.size, chosen.length) : on.length === 0 ? words.choose : on.length === 1 ? on[0]!.name : words.models(on.length);
  return (
    <div role="group" aria-label={words.reviewGroup}>
      <div className="composer-ai-row composer-ai-review">
        <span>{words.review}</span>
        <span>
          <button
            ref={menu.trigger}
            type="button"
            className="composer-ai-models"
            aria-haspopup="menu"
            aria-expanded={menu.open}
            aria-label={words.reviewModelsAre(summary)}
            title={[...reviewers.filter(({ id }) => running.has(id)), ...chosen].map(({ id, name, level }) => `${name} · ${levelName(level)}${running.has(id) ? ` · ${words.running}` : ""}`).join("\n")}
            disabled={starting}
            onClick={menu.onClick}
          >
            {running.size > 0 && <i className="composer-ai-dot" />}
            <span>{summary}</span>
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
          <button type="button" className="composer-ai-go" disabled={disabled || starting || chosen.length === 0} onClick={() => void start()}>
            {starting ? words.starting : words.start}
          </button>
        </span>
      </div>
      <div ref={menu.menu} popover="manual" role="menu" aria-label={words.reviewModels} className="composer-ai-menu">
        {reviewers.map((reviewer) => {
          const { id, name, level } = reviewer;
          const review = running.get(id);
          if (review !== undefined) return <Running key={id} reviewer={reviewer} threadId={review} onDone={onDone} />;
          return (
            <button key={id} type="button" role="menuitemcheckbox" tabIndex={-1} aria-checked={!off.includes(id)} onClick={() => turn(id)}>
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="m5 12.5 4.5 4.5L19 7.5" />
              </svg>
              <span>
                {name} <small>{levelName(level)}</small>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
