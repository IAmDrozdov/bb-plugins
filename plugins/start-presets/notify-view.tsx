// The bell in the sidebar footer: which notifications bb sends now, for every device at once.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { NOTIFY, type NotifyMode } from "./notify";
import { createModeStore, type ModeCalls } from "./notify-store";
import type { rpcContract } from "./server";
import { BELL } from "./sidebar-dom";

const MODES: readonly { mode: NotifyMode; label: string; text: string }[] = [
  { mode: "all", label: "Все", text: "Всё, что включено в настройках уведомлений bb." },
  { mode: "blocked", label: "Ждут меня", text: "Если чат ждёт вас дольше 30 секунд: вопрос, форма, ошибка." },
  { mode: "off", label: "Выкл", text: "Ничего не приходит, пока не смените режим." },
];

// bb draws the footer icon, a bell with a hollow dot, and it cannot change: the mode is drawn over it.
const MARK = (mode: NotifyMode) => `${BELL}[data-start-presets-mode="${mode}"] button`;

export const NOTIFY_CSS = `
${BELL} button { position: relative; }
${MARK("blocked")}::after { content: ""; position: absolute; top: calc(50% - 10px); left: calc(50% + 1.5px); width: 8px; height: 8px; border-radius: 50%; background: currentColor; box-shadow: 0 0 0 1.5px var(--sidebar); }
${MARK("off")}::after { content: ""; position: absolute; top: 50%; left: 50%; width: 20px; height: 1.5px; border-radius: 1px; background: currentColor; box-shadow: 0 0 0 1.25px var(--sidebar); transform: translate(-50%, -50%) rotate(45deg); }
/* bb's frame around the card grows by itself, on one clock, and is revealed from its lower edge: nothing moves under the mouse. */
section:has(> div [data-start-presets-notify]) { display: flex; flex-direction: column; justify-content: flex-end; transition: none !important; animation: start-presets-notify-open 350ms cubic-bezier(0.32, 0.72, 0, 1); }
section:has(> div [data-start-presets-notify]) > div { flex: none; }
@keyframes start-presets-notify-open { from { height: 0; } }
[data-start-presets-notify] { container-type: inline-size; padding: 8px; font-size: 12px; line-height: 1.35; color: var(--muted-foreground); }
[data-start-presets-notify] h3 { margin: 0 2px 6px; font-size: 11px; font-weight: 600; color: var(--foreground); }
[data-start-presets-notify] [role=radiogroup] { position: relative; display: grid; grid-template-columns: repeat(3, 1fr); padding: 2px; border-radius: 9px; background: color-mix(in oklab, var(--foreground) 9%, transparent); }
[data-start-presets-notify] [role=radiogroup] > span { position: absolute; inset: 2px auto 2px 2px; width: calc((100% - 4px) / 3); border-radius: 7px; background: var(--background); box-shadow: 0 1px 4px rgb(0 0 0 / 0.22), 0 0 0 0.5px color-mix(in oklab, var(--foreground) 22%, transparent); transition: transform 350ms cubic-bezier(0.32, 0.72, 0, 1); }
[data-start-presets-notify] [role=radiogroup] > span:is(.dark *) { background: color-mix(in oklab, var(--foreground) 32%, var(--background)); }
[data-start-presets-notify] [role=radio] { position: relative; min-width: 0; min-height: 26px; border-radius: 7px; line-height: 1.15; white-space: nowrap; cursor: pointer; touch-action: manipulation; transition: color 200ms; }
[data-start-presets-notify] [role=radio]:disabled { cursor: default; }
[data-start-presets-notify] [role=radio][aria-checked=true] { color: var(--foreground); font-weight: 600; }
[data-start-presets-notify] [role=radio][aria-checked=true]:is(.dark *) { color: #fff; }
[data-start-presets-notify] button:focus-visible { outline: 2px solid var(--ring); }
[data-start-presets-notify] > section { display: grid; margin: 8px 2px 0; }
[data-start-presets-notify] p { grid-area: 1 / 1; margin: 0; opacity: 0; visibility: hidden; text-wrap: balance; transition: opacity 90ms, visibility 0s 90ms; }
[data-start-presets-notify] p[data-shown] { opacity: 1; visibility: visible; transition: opacity 140ms 90ms; }
[data-start-presets-notify] p > button { color: var(--foreground); text-decoration: underline; cursor: pointer; }
@container (width < 225px) { [data-start-presets-notify] [role=radio] { white-space: normal; padding-inline: 4px; } }
@media (pointer: coarse) {
  ${MARK("off")}::after { width: 23px; height: 2px; }
  [data-start-presets-notify] h3 { font-size: 13px; }
  [data-start-presets-notify] p { font-size: 13px; }
  [data-start-presets-notify] [role=radio] { min-height: 42px; font-size: 14px; }
}
@media (prefers-reduced-motion: reduce) { section:has(> div [data-start-presets-notify]) { animation: none; } [data-start-presets-notify] * { transition: none !important; } }
`;

// One store for the footer icon and the card.
const store = createModeStore();
const useMode = () => useSyncExternalStore(store.subscribe, store.get, store.get);
function useCalls(): ModeCalls {
  const rpc = useRpc<typeof rpcContract>();
  return useMemo(() => ({ read: () => rpc.call("notifyMode"), write: (mode) => rpc.call("setNotifyMode", { mode }) }), [rpc]);
}

/** Shows the mode on the footer icon and keeps it current; mounted once, with the sidebar. */
export function NotifyMark({ bell }: { bell: HTMLElement | null }) {
  const calls = useCalls();
  const { mode } = useMode();
  const connection = useRealtimeConnectionState();
  // Signals are not replayed after a lost connection.
  useEffect(() => {
    if (connection !== "reconnecting") void store.load(calls);
  }, [connection, calls]);
  // A signal of an earlier click can come after a later one, so it only says that there is something to read.
  useRealtime(NOTIFY, () => void store.load(calls));
  useLayoutEffect(() => {
    const label = MODES.find((each) => each.mode === mode)?.label;
    if (bell === null || mode === null || label === undefined) return;
    const button = bell.querySelector("button");
    bell.dataset.startPresetsMode = mode;
    button?.setAttribute("aria-description", `Режим «${label}» на всех устройствах`);
    return () => {
      delete bell.dataset.startPresetsMode;
      button?.removeAttribute("aria-description");
    };
  }, [bell, mode]);
  return null;
}

export function NotifyCard() {
  const calls = useCalls();
  const { mode, failed } = useMode();
  const id = useId();
  const group = useRef<HTMLDivElement>(null);
  const index = MODES.findIndex((each) => each.mode === mode);

  useEffect(() => void store.load(calls), [calls]);
  // Opened from the keyboard, the card takes the focus: it comes before the bell in the page.
  useLayoutEffect(() => {
    if (document.activeElement?.matches(`${BELL} button:focus-visible`)) group.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
  }, []);

  const choose = (wanted: NotifyMode) => {
    if (wanted === mode) return;
    store.choose(wanted, calls).catch((error: unknown) => toast.error(`Уведомления: ${error instanceof Error ? error.message : String(error)}`));
  };
  const move = (step: number) => {
    const next = (Math.max(index, 0) + step + MODES.length) % MODES.length;
    choose(MODES[next]!.mode);
    group.current?.querySelectorAll("button")[next]?.focus();
  };

  return (
    <div data-start-presets-notify="">
      <h3 id={`${id}-title`}>Уведомления на всех устройствах</h3>
      <div
        ref={group}
        role="radiogroup"
        aria-labelledby={`${id}-title`}
        aria-busy={mode === null}
        onKeyDown={(event) => {
          const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
          if (step === undefined || mode === null) return;
          event.preventDefault();
          move(step);
        }}
      >
        {index < 0 ? null : <span aria-hidden style={{ transform: `translateX(${index * 100}%)` }} />}
        {MODES.map((each, at) => (
          <button
            key={each.mode}
            type="button"
            role="radio"
            aria-checked={each.mode === mode}
            aria-describedby={`${id}-${each.mode}`}
            disabled={mode === null}
            tabIndex={at === Math.max(index, 0) ? 0 : -1}
            onClick={() => choose(each.mode)}
          >
            {each.label}
          </button>
        ))}
      </div>
      {/* Every text keeps its place, so the card has one height in every mode. */}
      <section>
        {MODES.map((each) => (
          <p key={each.mode} id={`${id}-${each.mode}`} data-shown={each.mode === mode ? "" : undefined}>
            {each.text}
          </p>
        ))}
        <p role="status" data-shown={mode === null ? "" : undefined}>
          {failed ? (
            <>
              Не удалось узнать режим.{" "}
              <button type="button" onClick={() => void store.load(calls)}>
                Повторить
              </button>
            </>
          ) : mode === null ? (
            "Загружаю…"
          ) : null}
        </p>
      </section>
    </div>
  );
}
