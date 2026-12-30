// The live screen of a browser: its tabs and address, the picture that takes taps, and a field to type into it.
import { experimental_copyToClipboard as copyToClipboard } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import type { BrowserId } from "./browsers";
import type { ScreenInput, ScreenMessage, Tab } from "./protocol";
import { typedBetween } from "./typed";
import { useStrings } from "./use-strings";

const SMALLEST = { width: 320, height: 420 };
const HOLD_MS = 350;
const SLOP = 8;
const RESIZED_MS = 150;
const MOVES = ["Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;

interface Props {
  browser: BrowserId;
  /** The tab to show first. */
  asked: string | null;
  onLost: () => void;
  /** A link from a chat: only its own tab and those it opened, drawn at the width of the panel. */
  link?: { before: ReactNode; after: (url: string) => ReactNode; onGone: () => void };
}

export function LiveScreen({ browser, asked, onLost, link }: Props) {
  const t = useStrings();
  const [tab] = useState(asked);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  /** The tabs that were on this screen. */
  const [seen, setSeen] = useState<readonly string[]>([]);
  const only = link !== undefined;
  const picture = useRef<HTMLImageElement>(null);
  const socket = useRef<WebSocket | null>(null);
  const page = useRef({ width: 1, height: 1 });
  const [tabs, setTabs] = useState<{ list: Tab[]; current: string | null; known: boolean }>({ list: [], current: null, known: false });
  const [dialog, setDialog] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [taken, setTaken] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const send = (input: ScreenInput) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(input));
  };

  /** One pixel of the picture on one pixel of the screen: a size or a place between two of them blurs every letter. */
  const place = () => {
    if (picture.current === null || box.current === null) return;
    const { width, height } = page.current;
    const shrink = Math.min(1, box.current.clientWidth / width, box.current.clientHeight / height);
    const { style } = picture.current;
    // Chrome rounds a part of a pixel up.
    const whole = (size: number) => Math.ceil(size * shrink * devicePixelRatio - 0.01) / devicePixelRatio;
    [style.width, style.height, style.translate] = [`${whole(width)}px`, `${whole(height)}px`, "none"];
    const { left, top } = picture.current.getBoundingClientRect();
    const off = (at: number) => Math.round(at * devicePixelRatio) / devicePixelRatio - at;
    style.translate = `${off(left)}px ${off(top)}px`;
  };

  useEffect(() => {
    let ended = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let wait = 500;
    let sent = "";
    const fit = () => {
      place();
      const { clientWidth: width, clientHeight: height } = box.current ?? { clientWidth: 0, clientHeight: 0 };
      if (width === 0) return;
      const scale = Math.min(4, Math.max(0.5, devicePixelRatio));
      const size = { width: Math.max(SMALLEST.width, width), height: Math.max(SMALLEST.height, height), scale };
      // The keyboard of a phone only takes height away: the page inside keeps its size then.
      const key = `${size.width}x${matchMedia("(pointer: coarse)").matches ? "" : size.height}@${scale}`;
      if (key === sent) return;
      sent = key;
      send({ t: "size", size });
    };
    const connect = () => {
      const url = new URL("/api/v1/plugins/agent-browsers/http/screen", location.origin);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("browser", browser);
      if (tab !== null) url.searchParams.set("tab", tab);
      if (only) url.searchParams.set("only", "1");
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
          const resized = page.current.width !== message.width || page.current.height !== message.height;
          page.current = message;
          if (resized) place();
          setLive(true);
          setTaken(false);
          if (picture.current !== null) picture.current.src = `data:image/${message.type};base64,${message.data}`;
        } else if (message.t === "tabs") {
          if (!met) setNote(null);
          met = true;
          if (message.current === null) setLive(false);
          setTabs({ list: message.tabs, current: message.current, known: true });
          const { current } = message;
          if (current !== null) setSeen((before) => (before.includes(current) ? before : [...before, current]));
          setAddress(null);
        } else if (message.t === "taken") {
          setLive(false);
          setTaken(true);
        } else if (message.t === "dialog") setDialog(message.message);
        else if (message.t === "copied") void copyToClipboard({ text: message.text });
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
    let resized: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(resized);
      resized = setTimeout(fit, RESIZED_MS);
    });
    if (box.current !== null) observer.observe(box.current);
    // Another display, or another zoom of bb.
    let density: MediaQueryList | undefined;
    const watchDensity = () => {
      density?.removeEventListener("change", watchDensity);
      density = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      density.addEventListener("change", watchDensity);
      fit();
    };
    watchDensity();
    document.addEventListener("visibilitychange", look);
    connect();
    return () => {
      ended = true;
      clearTimeout(retry);
      clearTimeout(resized);
      observer.disconnect();
      density?.removeEventListener("change", watchDensity);
      document.removeEventListener("visibilitychange", look);
      socket.current?.close();
    };
  }, [browser, tab, only, onLost]);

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
    // With a mouse there is a keyboard: what is typed next goes to the page.
    if (event.pointerType === "mouse") field.current?.focus({ preventScroll: true });
  };

  const url = tabs.list.find(({ id }) => id === tabs.current)?.url ?? "";
  const strip = only ? tabs.list.filter(({ id }) => seen.includes(id)) : tabs.list;
  const away = !only && asked !== null && asked !== tabs.current && tabs.list.some(({ id }) => id === asked);
  return (
    <>
      {away ? (
        <button type="button" className="ab-plain" onClick={() => send({ t: "show", tab: asked })}>
          {t.showAsked}
        </button>
      ) : null}
      {only && strip.length < 2 ? null : (
        <div className="ab-tabs">
          {strip.map(({ id, title }) => (
            <span key={id} className="ab-tab" data-current={id === tabs.current || undefined}>
              <button type="button" onClick={() => send({ t: "show", tab: id })} title={title}>
                {title || t.newTab}
              </button>
              <button type="button" aria-label={t.closeTab} onClick={() => send({ t: "close", tab: id })}>
                ×
              </button>
            </span>
          ))}
          {only ? null : (
            <button type="button" className="ab-plain" aria-label={t.newTab} onClick={() => send({ t: "new" })}>
              +
            </button>
          )}
        </div>
      )}
      <form
        className="ab-bar"
        onSubmit={(event) => {
          event.preventDefault();
          if (address !== null) send({ t: "go", url: address });
          (document.activeElement as HTMLElement | null)?.blur();
        }}
      >
        {link?.before}
        <button type="button" className="ab-plain" aria-label={t.back} onClick={() => send({ t: "back" })}>
          ←
        </button>
        <button type="button" className="ab-plain" aria-label={t.reload} onClick={() => send({ t: "reload" })}>
          ↻
        </button>
        <input aria-label={t.address} inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={address ?? url} onChange={(event) => setAddress(event.target.value)} />
        {link?.after(url)}
      </form>
      <div className="ab-box" ref={box}>
        <img
          ref={picture}
          alt={t.screen}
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
        {live ? null : taken && tabs.current !== null ? (
          <div className="ab-wait">
            <p>{t.elsewhere}</p>
            <button type="button" className="ab-primary" onClick={() => tabs.current !== null && send({ t: "show", tab: tabs.current })}>
              {t.showHere}
            </button>
          </div>
        ) : only && tabs.current === null && tabs.known ? (
          <div className="ab-wait">
            <button type="button" className="ab-primary" onClick={link.onGone}>
              {t.openAgain}
            </button>
          </div>
        ) : (
          <p className="ab-wait">{tabs.current === null && tabs.known ? t.noTabs : t.connecting}</p>
        )}
        {dialog === null ? null : (
          <div className="ab-dialog">
            <p>{dialog || t.confirm}</p>
            <button type="button" className="ab-plain" onClick={() => send({ t: "dialog", accept: false })}>
              {t.cancel}
            </button>
            <button type="button" className="ab-primary" onClick={() => send({ t: "dialog", accept: true })}>
              {t.ok}
            </button>
          </div>
        )}
      </div>
      {note === null ? null : <p className="ab-note">{note}</p>}
      <div className="ab-bar ab-type">
        <input
          ref={field}
          aria-label={t.textForPage}
          placeholder={t.textHint}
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
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "c") return send({ t: "copy" });
            // Beside the chat the field is out of sight, so the arrows are for the page.
            if (only && MOVES.some((key) => key === event.key)) {
              event.preventDefault();
              send({ t: "key", key: event.key as (typeof MOVES)[number] });
              return setTyped("");
            }
            if (event.key !== "Enter" && event.key !== "Tab" && !(event.key === "Backspace" && typed === "")) return;
            event.preventDefault();
            send({ t: "key", key: event.key });
            if (event.key !== "Backspace") setTyped("");
          }}
        />
        <button type="button" className="ab-plain" aria-label={t.erase} onClick={() => (setTyped([...typed].slice(0, -1).join("")), send({ t: "key", key: "Backspace" }))}>
          ⌫
        </button>
        <button type="button" className="ab-plain" aria-label={t.enter} onClick={() => (setTyped(""), send({ t: "key", key: "Enter" }))}>
          ⏎
        </button>
      </div>
    </>
  );
}
