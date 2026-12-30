// One "AI" button in the message line. It opens a panel with the model, the access, the context, the reviews by other models
// and a place for another plugin's control; the ring around the letters is the limit of the plan.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import {
  experimental_DetailRow as DetailRow,
  experimental_PermissionModePicker as PermissionModePicker,
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_useThread as useThread,
  useComposers,
  useSdk,
  useSettings,
  type ComposerSelection,
  type ExperimentalProviderModelPickerRouting as Routing,
  type ExperimentalThreadHeaderRowProps,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk/app";
import { limitLevel, limitOf, parseLimits, useLimits, type Limit, type LimitWindow } from "./limits";
import { chatOf, composerPlaces, ONE_LINE, openPlusMenu } from "./one-line";
import { Reviews, useReviewers } from "./review";
import { stringsFor } from "./strings";

/** Another plugin may draw a control of its own here: it looks for the thread's id and listens for the event. */
export const SLOT = "data-small-input-slot";
export const SLOT_EVENT = "small-input:slot";
/** On its control there it may say the limits of the account it has chosen, as JSON. */
export const LIMITS = "data-small-input-limits";

/** From here on bb colors its own ring. */
const NEARLY_FULL = 75;
const FULL = 90;
const USAGE_POLL_MS = 30_000;

export const AI_CSS = `
.composer-ai { display: flex; flex: none; align-items: center; }
.composer-ai > button { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 8px; color: var(--muted-foreground); cursor: pointer; }
.composer-ai > button:hover, .composer-ai > button[aria-expanded=true] { background: var(--state-hover); color: var(--foreground); }
.composer-ai > button:focus-visible { outline: 2px solid var(--ring); }
.composer-ai text { font: 700 9.5px/1 -apple-system, system-ui, sans-serif; text-anchor: middle; fill: currentColor; }
.composer-ai [data-level] { transition: stroke-dasharray 350ms cubic-bezier(0.32, 0.72, 0, 1); }
.composer-ai [data-level=high], .composer-ai-usage[data-level=high] { color: var(--warning-text); }
.composer-ai [data-level=full], .composer-ai-usage[data-level=full] { color: var(--destructive-text, var(--destructive)); }
[data-promptbox-voice-active] .composer-ai { visibility: hidden; }
/* bb has no \`+\` in a folded field. This one stands exactly where bb's own comes when the field opens. */
.composer-ai > .composer-plus { display: none; border-radius: 6px; color: color-mix(in oklab, var(--subtle-foreground) 75%, transparent); }
.composer-ai > .composer-plus:hover { color: var(--muted-foreground); }
[data-promptbox-compact] .composer-ai > .composer-plus { display: grid; }
@container follow-up-composer style(--follow-up-composer-container-compact: true) { [data-promptbox-collapsed] .composer-ai > .composer-plus { display: grid; } }
@container promptbox (max-width: 320px) { .composer-ai > .composer-plus { display: none !important; } }
.composer-ai-panel {
  position: absolute; inset: auto 0 calc(100% + 8px) auto; z-index: 30; width: min(340px, 100%); max-height: calc(100dvh - 120px); overflow-y: auto; padding: 4px 6px; border: 1px solid var(--border);
  border-radius: 14px; background: var(--popover, var(--background)); box-shadow: 0 10px 32px rgb(0 0 0 / .14); font-size: 13px; color: var(--foreground);
  transform-origin: calc(100% - 130px) 100%; transition: opacity 180ms, scale 220ms cubic-bezier(0.32, 0.72, 0, 1);
}
.composer-ai-panel[inert] { visibility: hidden; opacity: 0; scale: .96; transition: opacity 180ms, scale 220ms cubic-bezier(0.32, 0.72, 0, 1), visibility 220ms; }
.composer-ai-row { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 12px; min-height: 40px; padding-inline: 8px 2px; overflow-x: clip; }
.composer-ai-row + .composer-ai-row, .composer-ai-row + [role=group] { border-top: 1px solid var(--border); }
.composer-ai-row > :first-child { color: var(--muted-foreground); }
.composer-ai-row > :last-child { justify-self: end; }
/* In a narrow chat bb leaves the reasoning level out of its pickers. There is room for it here, so they get a wide composer around them. */
.composer-ai-picker { container: promptbox-shell / inline-size; display: flex; justify-content: flex-end; width: 600px; pointer-events: none; }
.composer-ai-picker > * { pointer-events: auto; }
.composer-ai-row button { height: 28px; border-radius: 8px; }
.composer-ai-row:has(> [${SLOT}]):not(:has(> [${SLOT}] > * > :not([hidden]))) { display: none; }
.composer-ai-value { padding-inline-end: 8px; }
.composer-ai-picker[data-mode=full] button { color: var(--warning-text); }
.composer-ai-usage { display: flex; align-items: center; gap: 8px; max-width: 100%; padding-inline-end: 8px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.composer-ai-usage i { position: relative; flex: 0 1 72px; width: 72px; height: 4px; border-radius: 2px; overflow: hidden; background: color-mix(in srgb, currentColor 18%, transparent); }
.composer-ai-usage i::before { content: ""; position: absolute; inset: 0; width: var(--share); border-radius: inherit; background: currentColor; }
@media (pointer: coarse) {
  .composer-ai > button { width: 42px; height: 42px; }
  .composer-ai-row { min-height: 48px; }
  .composer-ai-row button { height: 42px; }
}
@media (prefers-reduced-motion: reduce) { .composer-ai-panel, .composer-ai-panel[inert], .composer-ai [data-level] { transition: none; } }
`;

/** bb's pickers report a value of their own when their list loads. Only what the user picked may reach the chat. */
function useOnlyPicked<Value>(apply: (value: Value) => void) {
  const touched = useRef(false);
  const touch = useCallback(() => void (touched.current = true), []);
  const onChange = useCallback((value: Value) => void (touched.current && apply(value)), [apply]);
  return { onChange, touch: { onPointerDownCapture: touch, onKeyDownCapture: touch } };
}

type Apply = (selection: ComposerSelection) => void;
type Model = Required<Pick<ComposerSelection, "providerId" | "model" | "reasoningLevel">> & Pick<ComposerSelection, "serviceTier">;

const ModelTool = memo(function ModelTool({ value, routing, apply, disabled }: { value: Model; routing: Routing; apply: Apply; disabled: boolean }) {
  const { onChange, touch } = useOnlyPicked<Model>(apply);
  return (
    <span className="composer-ai-picker" {...touch}>
      <ProviderModelPicker value={value} onChange={onChange} routing={routing} align="end" disabled={disabled} />
    </span>
  );
});

type Mode = NonNullable<ComposerSelection["permissionMode"]>;

interface Access {
  providerId: string;
  mode: Mode;
  routing: Routing;
  apply: Apply;
  disabled: boolean;
}

const AccessTool = memo(function AccessTool({ providerId, mode, routing, apply, disabled }: Access) {
  const { onChange, touch } = useOnlyPicked<Mode>(useCallback((permissionMode) => apply({ permissionMode }), [apply]));
  return (
    <span className="composer-ai-picker" data-mode={mode} {...touch}>
      <PermissionModePicker providerId={providerId} value={mode} onChange={onChange} routing={routing} align="end" disabled={disabled} />
    </span>
  );
});

export interface Usage {
  percent: number;
  tokens: string;
}

const thousands = (tokens: number) => `${Math.round(tokens / 1000)}k`;

export function usageOf(usage: { usedTokens: number; modelContextWindow: number } | null | undefined): Usage | null {
  if (!usage || usage.modelContextWindow <= 0) return null;
  const share = Math.min(Math.max(usage.usedTokens / usage.modelContextWindow, 0), 1);
  return { percent: Math.round(share * 100), tokens: `${thousands(usage.usedTokens)} / ${thousands(usage.modelContextWindow)}` };
}

interface Head {
  usage: Usage | null;
  plan: boolean;
}
const NO_HEAD: Head = { usage: null, plan: false };

/** How full the context is and whether the turn plans: read when a turn starts and ends, and now and then while it runs. */
function useHead(threadId: string): Head {
  const sdk = useSdk();
  const status = useThread(threadId).thread?.status;
  const [head, setHead] = useState(NO_HEAD);
  useEffect(() => {
    const stop = new AbortController();
    const read = () => {
      if (document.visibilityState !== "visible") return;
      sdk.threads.experimental_headState({ threadId, signal: stop.signal }).then(
        (state) => {
          const next: Head = { usage: usageOf(state.contextWindowUsage), plan: state.activePromptMode?.mode === "plan" };
          if (!stop.signal.aborted) setHead((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
        },
        () => undefined,
      );
    };
    read();
    const timer = status === "active" ? setInterval(read, USAGE_POLL_MS) : undefined;
    document.addEventListener("visibilitychange", read);
    return () => {
      stop.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, [sdk, threadId, status]);
  return head;
}

const levelOf = ({ percent }: Usage) => (percent >= FULL ? "full" : percent >= NEARLY_FULL ? "high" : "low");

/** The letters in a ring that fills with the limit. */
function AiIcon({ limit }: { limit: Limit | null }) {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.75">
      <circle cx="12" cy="12" r="10.5" opacity=".25" />
      {limit && <circle cx="12" cy="12" r="10.5" pathLength="100" strokeDasharray={`${limit.percent} 100`} transform="rotate(-90 12 12)" data-level={limitLevel(limit.percent)} />}
      <text x="12" y="15.4" stroke="none">AI</text>
    </svg>
  );
}

function Meter({ percent, level, children }: { percent: number; level: string; children: ReactNode }) {
  return (
    <span className="composer-ai-usage" data-level={level}>
      <i style={{ "--share": `${percent}%` } as CSSProperties} />
      {children}
    </span>
  );
}

/** The same number for the Info tab of the side panel, at any level. */
export function UsageRow({ threadId }: ExperimentalThreadInfoProps) {
  const on = useSettings().values?.oneLine === true;
  return on ? <UsageDetail threadId={threadId} /> : null;
}
function UsageDetail({ threadId }: { threadId: string }) {
  const { usage } = useHead(threadId);
  const { percent } = stringsFor(useSettings().values?.language);
  return usage && <DetailRow icon="Layers" label="Context">{`${percent(usage.percent)} · ${usage.tokens}`}</DetailRow>;
}

/** The pickers' values in the chat's composer; the last known ones, not to be changed, while bb has none (an archived chat). */
function useSelection(threadId: string): { selection: ComposerSelection | null; apply: Apply; disabled: boolean } {
  const composer = useComposers().find(({ scope }) => scope.kind === "thread" && scope.threadId === threadId);
  const last = useRef<ComposerSelection | null>(null);
  const current = useRef(composer);
  if (composer?.selection) last.current = composer.selection;
  useLayoutEffect(() => {
    current.current = composer;
  });
  const apply = useCallback<Apply>((selection) => {
    current.current?.setSelection(selection).catch((error: unknown) => {
      toast.error(error instanceof Error ? error.message : String(error));
    });
  }, []);
  return { selection: last.current, apply, disabled: composer === undefined };
}

/** The chats that have their tools: the layout holds while there is one. */
const equipped = new Set<object>();
function equip(chat: object, has: boolean) {
  if (has) equipped.add(chat);
  else equipped.delete(chat);
  document.documentElement.toggleAttribute(ONE_LINE, equipped.size > 0);
}

/** Keeps the button's box in bb's row of buttons and the panel's over the field. bb may draw either anew at any time. */
function useBoxes(row: RefObject<HTMLElement | null>, threadId: string) {
  const [boxes, setBoxes] = useState<{ button: HTMLElement; panel: HTMLElement } | null>(null);
  useLayoutEffect(() => {
    const chat = row.current && chatOf(row.current);
    const button = document.createElement("div");
    const panel = document.createElement("div");
    button.className = "composer-ai";
    const place = () => {
      if (button.isConnected && panel.isConnected) return;
      const places = composerPlaces(chat);
      equip(button, places !== null);
      if (places === null) return;
      places.buttons.prepend(button);
      places.composer.append(panel);
      window.dispatchEvent(new Event(SLOT_EVENT));
    };
    place();
    setBoxes({ button, panel });
    const changes = new MutationObserver(place);
    if (chat) changes.observe(chat, { childList: true, subtree: true });
    return () => {
      changes.disconnect();
      equip(button, false);
      button.remove();
      panel.remove();
    };
  }, [row, threadId]);
  return boxes;
}

/** Closes the panel on a press outside it, on Escape and when the focus leaves the composer. A list open over it goes first. */
function useDismiss(open: boolean, boxes: { button: HTMLElement; panel: HTMLElement } | null, close: (backToText: boolean) => void) {
  useEffect(() => {
    if (!open || boxes === null) return;
    const listIsOpen = () => boxes.panel.querySelector('[aria-expanded="true"]') !== null;
    const isIn = (target: EventTarget | null, ...places: (Element | null)[]) => target instanceof Node && places.some((place) => place?.contains(target));
    const onPress = ({ target }: Event) => {
      if (!listIsOpen() && !isIn(target, boxes.panel, boxes.button)) close(false);
    };
    const onFocus = ({ target }: Event) => {
      if (!listIsOpen() && !isIn(target, boxes.panel.parentElement)) close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || listIsOpen()) return;
      // bb hides its composer while it waits for an approval. Escape is not for the panel then, nor in a dialog.
      if (boxes.panel.closest("[hidden]") !== null || !(isIn(event.target, boxes.panel.parentElement) || event.target === document.body)) return;
      // In the field Escape means something else to bb.
      event.preventDefault();
      event.stopImmediatePropagation();
      close(true);
    };
    window.addEventListener("pointerdown", onPress, true);
    window.addEventListener("focusin", onFocus, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("focusin", onFocus, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, boxes, close]);
}

function Slot({ threadId, onLimits }: { threadId: string; onLimits: (limits: string | null) => void }) {
  const place = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!place.current) return;
    const node = place.current;
    const read = () => onLimits(node.querySelector(`[${LIMITS}]`)?.getAttribute(LIMITS) ?? null);
    const changes = new MutationObserver(read);
    changes.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: [LIMITS] });
    read();
    return () => changes.disconnect();
  }, [threadId, onLimits]);
  useLayoutEffect(() => {
    const tell = () => void window.dispatchEvent(new Event(SLOT_EVENT));
    tell();
    // Once it has left the page.
    return () => queueMicrotask(tell);
  }, [threadId]);
  return <span ref={place} {...{ [SLOT]: threadId }} />;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="composer-ai-row">
      <span>{label}</span>
      {children}
    </div>
  );
}

function Tools({ threadId, projectId, environment }: ExperimentalThreadHeaderRowProps) {
  const row = useRef<HTMLSpanElement>(null);
  const boxes = useBoxes(row, threadId);
  const { selection, apply, disabled } = useSelection(threadId);
  const { usage, plan } = useHead(threadId);
  const [open, setOpen] = useState(false);
  const byKeyboard = useRef(false);
  const close = useCallback(
    (backToText: boolean) => {
      setOpen(false);
      const text = boxes?.panel.parentElement?.querySelector<HTMLElement>(".ProseMirror");
      if (backToText) text?.focus();
      // The panel is not bb's, so bb did not hear the focus go from it. Now it looks where the focus is, and may fold the field.
      else text?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    },
    [boxes],
  );
  useDismiss(open, boxes, close);
  useEffect(() => {
    if (open && byKeyboard.current) boxes?.panel.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [open, boxes]);
  const environmentId = environment?.id;
  const routing = useMemo<Routing>(
    () => (environmentId === undefined ? { kind: "project", projectId } : { kind: "environment", environmentId }),
    [environmentId, projectId],
  );
  const { providerId, model, reasoningLevel, permissionMode } = selection ?? {};
  const [told, setTold] = useState<string | null>(null);
  const given = useMemo<LimitWindow[] | null>(() => parseLimits(told), [told]);
  const words = stringsFor(useSettings().values?.language);
  const limit = limitOf(useLimits(threadId, environmentId, providerId, given), model, Date.now(), words);
  const title = words.title(useReviewers().reviewers.length > 0);
  const name = `${title}${limit ? words.limitIs(limit.text) : ""}`;
  return (
    <span ref={row} hidden>
      {boxes &&
        createPortal(
          <>
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={open}
              aria-label={name}
              title={open ? undefined : name}
              // The caret stays in the text, so the field does not fold under the panel.
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                byKeyboard.current = event.detail === 0;
                if (open) close(boxes.panel.contains(document.activeElement));
                else setOpen(true);
              }}
            >
              <AiIcon limit={limit} />
            </button>
            <button
              type="button"
              className="composer-plus"
              aria-label="Prompt actions"
              aria-haspopup="menu"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => boxes.panel.parentElement && openPlusMenu(boxes.panel.parentElement)}
            >
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                <path d="M12 4v16m8-8H4" />
              </svg>
            </button>
          </>,
          boxes.button,
        )}
      {boxes &&
        createPortal(
          // Drawn while it is closed too: the lists are loaded by the time it opens, and the other plugin keeps its place.
          <div className="composer-ai-panel" role="dialog" aria-label={title} inert={!open}>
            {providerId && model && reasoningLevel && (
              <Row label={words.model}>
                <ModelTool value={selection as Model} routing={routing} apply={apply} disabled={disabled} />
              </Row>
            )}
            <Row label={words.subscription}>
              <Slot threadId={threadId} onLimits={setTold} />
            </Row>
            {providerId && permissionMode && (
              <Row label={words.access}>
                {plan ? <span className="composer-ai-value">Plan</span> : <AccessTool providerId={providerId} mode={permissionMode} routing={routing} apply={apply} disabled={disabled} />}
              </Row>
            )}
            {limit && (
              <Row label={words.limit}>
                <Meter percent={limit.percent} level={limitLevel(limit.percent)}>
                  {limit.text}
                </Meter>
              </Row>
            )}
            {usage && (
              <Row label={words.context}>
                <Meter percent={usage.percent} level={levelOf(usage)}>
                  {words.percent(usage.percent)} · {usage.tokens}
                </Meter>
              </Row>
            )}
            <Reviews threadId={threadId} open={open} disabled={disabled} />
          </div>,
          boxes.panel,
        )}
    </span>
  );
}

export function AiButton(props: ExperimentalThreadHeaderRowProps) {
  return useSettings().values?.oneLine === true ? <Tools key={props.threadId} {...props} /> : null;
}
