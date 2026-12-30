// The page: which browser, its tabs and address, the live picture that takes taps, and a field to type into it.
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { BrowserId } from "./browsers";
import type { ScreenInput, ScreenMessage, Tab } from "./protocol";
import { typedBetween } from "./typed";
import { useBrowsers } from "./use-browsers";

const NAMES: Record<BrowserId, string> = { personal: "Личный", work: "Рабочий" };
const isBrowser = (text: string): text is BrowserId => text in NAMES;
/** Below this width the page inside takes the width of the screen, or its text is too small to read. */
const NARROW = 640;
const HOLD_MS = 350;
const SLOP = 8;

export function ScreenPage({ subPath }: { subPath: string }) {
  const { state, read, rpc } = useBrowsers();
  const navigate = useBbNavigate();
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Chosen once: a request that comes later must not change the screen under someone who types a password.
  const [first, setFirst] = useState<BrowserId | null>(null);
  if (first === null && state !== null) setFirst(state.help[0]?.browser ?? "personal");
  const browser: BrowserId = isBrowser(subPath) ? subPath : (first ?? "personal");
  const help = state?.help.find((item) => item.browser === browser);
  const mode = state?.browsers.find(({ id }) => id === browser)?.mode;

  const run = (work: Promise<unknown>) => {
    setBusy(true);
    setNote(null);
    work.catch((error: unknown) => setNote(error instanceof Error ? error.message : String(error))).finally(() => (setBusy(false), read()));
  };

  return (
    <div className="ab-page">
      <div className="ab-segments" role="tablist">
        {(Object.keys(NAMES) as BrowserId[]).map((id) => (
          <button key={id} type="button" role="tab" aria-selected={id === browser} onClick={() => navigate.toPluginPanel("screen", { subPath: id, replace: true })}>
            {NAMES[id]}
            {state?.help.some((item) => item.browser === id) ? <i aria-label="ждёт тебя" /> : null}
          </button>
        ))}
      </div>
      {help === undefined ? null : (
        <div className="ab-help ab-help-page">
          <p className="ab-help-text">
            <b>{help.why}</b>
            <span>{mode === "signin" ? "Сделай это в окне Chrome на Mac" : "Сделай это на экране ниже"} и нажми «Готово». Агент продолжит сам.</span>
          </p>
          <button type="button" className="ab-primary" disabled={busy} onClick={() => run(rpc.call("helpDone", { id: help.id }))}>
            Готово
          </button>
          <button type="button" className="ab-drop" disabled={busy} aria-label="Убрать" title="Убрать, агенту ничего не отвечать" onClick={() => run(rpc.call("helpDrop", { id: help.id }))}>
            ×
          </button>
        </div>
      )}
      {note === null ? null : <p className="ab-note">{note}</p>}
      {state === null ? null : mode === "agent" ? (
        <LiveScreen key={browser} browser={browser} asked={help?.tab ?? null} onLost={read} />
      ) : (
        <div className="ab-empty">
          <p>{mode === "signin" ? "Браузер открыт для входа как обычный Chrome, без агентов." : "Браузер сейчас закрыт."}</p>
          <button type="button" className="ab-primary" disabled={busy} onClick={() => run(rpc.call("start", { browser }))}>
            {busy ? "Запускаю…" : mode === "signin" ? "Вернуть агентам" : "Запустить"}
          </button>
        </div>
      )}
    </div>
  );
}

function LiveScreen({ browser, asked, onLost }: { browser: BrowserId; asked: string | null; onLost: () => void }) {
  const [tab] = useState(asked);
  const box = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const socket = useRef<WebSocket | null>(null);
  const page = useRef({ width: 1, height: 1 });
  const [tabs, setTabs] = useState<{ list: Tab[]; current: string | null; known: boolean }>({ list: [], current: null, known: false });
  const [dialog, setDialog] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const send = (input: ScreenInput) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(input));
  };

  useEffect(() => {
    let ended = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let wait = 500;
    let sent = "";
    const fit = () => {
      const { clientWidth: width, clientHeight: height } = box.current ?? { clientWidth: 0, clientHeight: 0 };
      if (width === 0) return;
      const size = width < NARROW ? { width: Math.max(320, width), height: Math.max(420, height) } : null;
      // The keyboard of a phone only takes height away: the page inside keeps its size then.
      const key = size === null ? "own" : String(size.width);
      if (key === sent) return;
      sent = key;
      send({ t: "size", size });
    };
    const connect = () => {
      const url = new URL("/api/v1/plugins/agent-browsers/http/screen", location.origin);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("browser", browser);
      if (tab !== null) url.searchParams.set("tab", tab);
      const next = new WebSocket(url);
      let met = false;
      socket.current = next;
      next.onopen = () => {
        wait = 500;
        sent = "";
        fit();
      };
      next.onmessage = ({ data }) => {
        if (socket.current !== next) return;
        const message = JSON.parse(String(data)) as ScreenMessage;
        if (message.t === "frame") {
          page.current = message;
          setLive(true);
          if (picture.current !== null) picture.current.src = `data:image/jpeg;base64,${message.data}`;
        } else if (message.t === "tabs") {
          if (!met) setNote(null);
          met = true;
          if (message.current === null) setLive(false);
          setTabs({ list: message.tabs, current: message.current, known: true });
          setAddress(null);
        } else if (message.t === "dialog") setDialog(message.message);
        else setNote(message.message);
      };
      next.onclose = () => {
        // One that closed late, after the next one took over, has no say.
        if (socket.current !== next) return;
        setLive(false);
        if (!ended) onLost();
        if (ended || document.hidden) return;
        retry = setTimeout(connect, wait);
        wait = Math.min(wait * 2, 8_000);
      };
    };
    // A page nobody looks at takes no pictures.
    const look = () => {
      clearTimeout(retry);
      if (document.hidden) socket.current?.close();
      else if (socket.current === null || socket.current.readyState > WebSocket.OPEN) connect();
    };
    const observer = new ResizeObserver(fit);
    if (box.current !== null) observer.observe(box.current);
    document.addEventListener("visibilitychange", look);
    connect();
    return () => {
      ended = true;
      clearTimeout(retry);
      observer.disconnect();
      document.removeEventListener("visibilitychange", look);
      socket.current?.close();
    };
  }, [browser, tab, onLost]);

  // A tap is a click, a slide scrolls, a long press holds the button down: some checks ask for that.
  const touch = useRef<{ x: number; y: number; left: number; top: number; state: "wait" | "scroll" | "hold"; timer: ReturnType<typeof setTimeout> } | null>(null);
  const at = (event: { clientX: number; clientY: number }) => {
    const rect = picture.current!.getBoundingClientRect();
    return { x: ((event.clientX - rect.left) / rect.width) * page.current.width, y: ((event.clientY - rect.top) / rect.height) * page.current.height };
  };
  const scale = () => page.current.width / Math.max(1, picture.current!.getBoundingClientRect().width);
  const down = (event: PointerEvent) => {
    if (event.button !== 0 || !live) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setTyped("");
    setNote(null);
    const point = at(event);
    const hold = () => {
      if (touch.current?.state !== "wait") return;
      touch.current.state = "hold";
      send({ t: "down", ...point });
    };
    touch.current = { x: event.clientX, y: event.clientY, left: event.clientX, top: event.clientY, state: "wait", timer: setTimeout(hold, HOLD_MS) };
    if (event.pointerType === "mouse") hold();
  };
  const move = (event: PointerEvent) => {
    const now = touch.current;
    if (now === null) return;
    if (now.state === "wait" && Math.hypot(event.clientX - now.x, event.clientY - now.y) > SLOP) now.state = "scroll";
    if (now.state === "hold") send({ t: "move", ...at(event) });
    else if (now.state === "scroll") {
      send({ t: "wheel", ...at(event), dx: (now.left - event.clientX) * scale(), dy: (now.top - event.clientY) * scale() });
      [now.left, now.top] = [event.clientX, event.clientY];
    }
  };
  const up = (event: PointerEvent) => {
    const now = touch.current;
    touch.current = null;
    if (now === null) return;
    clearTimeout(now.timer);
    if (now.state === "wait") send({ t: "tap", ...at(event) });
    else if (now.state === "hold") send({ t: "up", ...at(event) });
  };

  const url = tabs.list.find(({ id }) => id === tabs.current)?.url ?? "";
  const away = asked !== null && asked !== tabs.current && tabs.list.some(({ id }) => id === asked);
  return (
    <>
      {away ? (
        <button type="button" className="ab-plain" onClick={() => send({ t: "show", tab: asked })}>
          Показать вкладку, о которой просит агент
        </button>
      ) : null}
      <div className="ab-tabs">
        {tabs.list.map(({ id, title }) => (
          <span key={id} className="ab-tab" data-current={id === tabs.current || undefined}>
            <button type="button" onClick={() => send({ t: "show", tab: id })} title={title}>
              {title || "Новая вкладка"}
            </button>
            <button type="button" aria-label="Закрыть вкладку" onClick={() => send({ t: "close", tab: id })}>
              ×
            </button>
          </span>
        ))}
        <button type="button" className="ab-plain" aria-label="Новая вкладка" onClick={() => send({ t: "new" })}>
          +
        </button>
      </div>
      <form
        className="ab-bar"
        onSubmit={(event) => {
          event.preventDefault();
          if (address !== null) send({ t: "go", url: address });
          (document.activeElement as HTMLElement | null)?.blur();
        }}
      >
        <button type="button" className="ab-plain" aria-label="Назад" onClick={() => send({ t: "back" })}>
          ←
        </button>
        <button type="button" className="ab-plain" aria-label="Обновить" onClick={() => send({ t: "reload" })}>
          ↻
        </button>
        <input aria-label="Адрес" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={address ?? url} onChange={(event) => setAddress(event.target.value)} />
      </form>
      <div className="ab-box" ref={box}>
        <img
          ref={picture}
          alt="Экран браузера"
          draggable={false}
          data-live={live || undefined}
          onLoad={() => send({ t: "shown" })}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onContextMenu={(event) => event.preventDefault()}
          onWheel={(event) => send({ t: "wheel", ...at(event), dx: event.deltaX * scale(), dy: event.deltaY * scale() })}
        />
        {live ? null : <p className="ab-wait">{tabs.current === null && tabs.known ? "Все вкладки закрыты. Открой новую кнопкой «+»." : "Подключаюсь к браузеру…"}</p>}
        {dialog === null ? null : (
          <div className="ab-dialog">
            <p>{dialog || "Сайт просит подтверждение"}</p>
            <button type="button" className="ab-plain" onClick={() => send({ t: "dialog", accept: false })}>
              Отмена
            </button>
            <button type="button" className="ab-primary" onClick={() => send({ t: "dialog", accept: true })}>
              ОК
            </button>
          </div>
        )}
      </div>
      {note === null ? null : <p className="ab-note">{note}</p>}
      <div className="ab-bar">
        <input
          aria-label="Текст для страницы"
          placeholder="Нажми на поле на экране и печатай сюда"
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={typed}
          onChange={(event) => {
            const { erase, text } = typedBetween(typed, event.target.value);
            if (erase > 0 || text !== "") send({ t: "type", erase, text });
            setTyped(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key !== "Enter" && event.key !== "Tab" && !(event.key === "Backspace" && typed === "")) return;
            event.preventDefault();
            send({ t: "key", key: event.key });
            if (event.key !== "Backspace") setTyped("");
          }}
        />
        <button type="button" className="ab-plain" aria-label="Стереть символ" onClick={() => (setTyped([...typed].slice(0, -1).join("")), send({ t: "key", key: "Backspace" }))}>
          ⌫
        </button>
        <button type="button" className="ab-plain" aria-label="Ввод" onClick={() => (setTyped(""), send({ t: "key", key: "Enter" }))}>
          ⏎
        </button>
      </div>
    </>
  );
}
