// A page's video on the TV: the list of devices beside the video's button, and the remote.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import type { PluginRpcResult } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../server";
import { clock, placeMenu, timeNow, type Box } from "@/lib/cast/view";
import type { Strings } from "@/lib/strings";
import "./cast.css";

type Contract = typeof rpcContract;
export type CastState = NonNullable<PluginRpcResult<Contract["cast_state"]>["state"]>;
type Device = PluginRpcResult<Contract["cast_devices"]>["devices"][number];
type Command = { action: "play" | "pause" | "stop" } | { action: "seek"; time: number };

/** A video's request for the TV, with its button's box in the window. */
export type CastRequest = { src: string; time: number; box: Box; side: "left" | "right" };
type Seen = { state: CastState; at: number };

/** What this page has on the TV. `enabled` turns true once the page says it has videos, so other reports ask nothing. */
export function useCast(report: string | null, enabled: boolean) {
  const rpc = useRpc<Contract>();
  const [seen, setSeen] = useState<Seen | null>(null);
  /** Counts the server's messages: an answer that comes after a newer message is dropped. */
  const heard = useRef(0);

  const take = useCallback(
    (state: CastState | null) => setSeen(state !== null && state.report === report ? { state, at: Date.now() } : null),
    [report],
  );
  useRealtime("cast", (payload) => {
    heard.current += 1;
    if (enabled) take(payload as CastState | null);
  });
  const connection = useRealtimeConnectionState();
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const read = () => {
      if (document.visibilityState !== "visible") return;
      const before = heard.current;
      rpc.call("cast_state", {}).then(({ state }) => live && before === heard.current && take(state), () => undefined);
    };
    read();
    // A phone that slept missed the messages, and so did a page whose connection broke.
    document.addEventListener("visibilitychange", read);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", read);
    };
  }, [rpc, enabled, take, connection]);

  const start = useCallback(
    async (device: string, { src, time }: CastRequest) => {
      if (report === null) return;
      const before = heard.current;
      try {
        const { state } = await rpc.call("cast_start", { report, src, device, time });
        if (before === heard.current) take(state);
      } catch {
        take({ report, src, device: "", time, duration: null, phase: "failed", error: "unreachable" });
      }
    },
    [rpc, report, take],
  );
  const control = useCallback(
    (command: Command) => {
      if (command.action === "stop") take(null);
      const before = heard.current;
      rpc.call("cast_control", command).then(({ state }) => before === heard.current && take(state), () => undefined);
    },
    [rpc, take],
  );
  return { seen, start, control };
}

const PATHS = {
  tv: "M4 5h16a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 17H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 5zM8 20.5h8",
  cast: "M3 8V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6M3 12a8 8 0 0 1 8 8M3 16a4 4 0 0 1 4 4M3 20h.01",
  play: "M8 5.5v13l10.5-6.5z",
  pause: "M8.5 5.5v13M15.5 5.5v13",
  stop: "M7 7h10v10H7z",
  close: "m7 7 10 10M17 7 7 17",
};

function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" data-cast-icon={name}>
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The button over a video in bb's own player. A framed page draws its own (lib/media-frame.ts). */
export function CastButton({ label, onClick }: { label: string; onClick: (box: Box) => void }) {
  return (
    <button type="button" data-cast-button="" aria-label={label} title={label} onClick={(event) => onClick(event.currentTarget.getBoundingClientRect())}>
      <Icon name="cast" />
    </button>
  );
}

/** Follows the height of what is inside, so a list that arrives does not jump. */
function Growing({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (inner.current === null) return;
    const observer = new ResizeObserver(([entry]) => entry && setHeight(entry.contentRect.height));
    observer.observe(inner.current);
    return () => observer.disconnect();
  }, []);
  return (
    <div data-cast-growing="" style={{ height: height ?? undefined }}>
      <div ref={inner}>{children}</div>
    </div>
  );
}

type MenuProps = { request: CastRequest; t: Strings; onPick: (device: string) => Promise<void>; onClose: () => void };

export function CastMenu({ request, t, onPick, onClose }: MenuProps) {
  const rpc = useRpc<Contract>();
  const panel = useRef<HTMLDivElement>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [search, setSearch] = useState(0);

  useEffect(() => {
    let live = true;
    setDevices(null);
    setFailed(false);
    rpc.call("cast_devices", {}).then(
      (result) => live && setDevices(result.devices),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [rpc, search]);

  useLayoutEffect(() => {
    const element = panel.current;
    if (element === null) return;
    element.showPopover();
    // Takes the focus out of the report: a click back into it then closes the menu through `blur`.
    element.focus({ preventScroll: true });
    const hide = () => element.isConnected && element.matches(":popover-open") && element.hidePopover();
    const onToggle = (event: Event) => {
      if ((event as ToggleEvent).newState === "closed") onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      const items = Array.from(element.querySelectorAll<HTMLButtonElement>("button"));
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown") items[(at + 1) % items.length]?.focus();
      else if (event.key === "ArrowUp") items[(at <= 0 ? items.length : at) - 1]?.focus();
      else if (event.key === "Escape") hide();
      else return;
      // bb and the full-window view must not act on these keys too.
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onScroll = (event: Event) => {
      // Only what moves the video under the list: a terminal in a side panel scrolls by itself.
      if (event.target instanceof Node && event.target !== element && event.target.contains(element)) hide();
    };
    element.addEventListener("toggle", onToggle);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", hide);
    window.addEventListener("blur", hide);
    return () => {
      element.removeEventListener("toggle", onToggle);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("blur", hide);
    };
  }, [onClose]);

  const nothing = failed || devices?.length === 0;
  return (
    <div
      ref={panel}
      popover="auto"
      tabIndex={-1}
      role="dialog"
      aria-label={t.castTitle}
      data-cast-menu=""
      style={placeMenu(request.box, { width: window.innerWidth, height: window.innerHeight }, request.side)}
    >
      <p data-cast-title="">{t.castTitle}</p>
      <Growing>
        {devices === null && !failed ? (
          <p data-cast-note="" role="status">
            <span data-cast-spinner="" />
            {t.castSearching}
          </p>
        ) : null}
        {nothing ? (
          <>
            <p data-cast-note="" role="status">{t.castNothing}</p>
            <button type="button" onClick={() => setSearch((value) => value + 1)}>
              <Icon name="cast" />
              <span>{t.castAgain}</span>
            </button>
          </>
        ) : null}
        {devices?.map((device) => (
          <button
            key={device.id}
            type="button"
            onClick={() => {
              panel.current?.hidePopover();
              void onPick(device.id);
            }}
          >
            <Icon name="tv" />
            <span>
              {device.name}
              {device.model === "" || device.model === device.name ? null : <small>{device.model}</small>}
            </span>
          </button>
        ))}
      </Growing>
    </div>
  );
}

type RemoteProps = { seen: Seen; t: Strings; control: ReturnType<typeof useCast>["control"] };

export function CastRemote({ seen: { state, at }, t, control }: RemoteProps) {
  const { phase, duration, device } = state;
  const [, tick] = useState(0);
  const [draft, setDraft] = useState<number | null>(null);
  const seek = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = phase === "playing" || phase === "paused" || phase === "buffering";

  useEffect(() => {
    if (phase !== "playing") return;
    const timer = setInterval(() => document.visibilityState === "visible" && tick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [phase]);
  // The TV's own answer replaces the place the reader dragged to.
  useEffect(() => {
    if (seek.current === null) setDraft(null);
  }, [at]);
  useEffect(() => () => {
    if (seek.current !== null) clearTimeout(seek.current);
  }, []);

  const time = draft ?? timeNow(state, Date.now() - at);
  const onSeek = (value: number) => {
    setDraft(value);
    if (seek.current !== null) clearTimeout(seek.current);
    seek.current = setTimeout(() => {
      seek.current = null;
      control({ action: "seek", time: value });
    }, 250);
  };
  const text =
    phase === "failed" ? t.castErrors[state.error ?? "lost"] : phase === "converting" ? t.castConverting : phase === "connecting" ? t.castConnecting : null;

  return (
    <div data-cast-remote="" data-phase={phase} role="group" aria-label={t.castOn(device)}>
      <Icon name="cast" />
      <span data-cast-device="" title={device}>{device}</span>
      {live ? (
        <>
          <button
            type="button"
            aria-label={phase === "paused" ? t.castPlay : t.castPause}
            onClick={() => control({ action: phase === "paused" ? "play" : "pause" })}
          >
            <Icon name={phase === "paused" ? "play" : "pause"} />
          </button>
          <input
            type="range"
            aria-label={t.castPosition}
            aria-valuetext={clock(time)}
            min={0}
            max={Math.max(1, Math.floor(duration ?? 0))}
            step={1}
            value={Math.floor(time)}
            disabled={duration === null}
            onChange={(event) => onSeek(Number(event.target.value))}
          />
          <span data-cast-time="">
            {clock(time)}
            {duration === null ? null : <span> / {clock(duration)}</span>}
          </span>
        </>
      ) : (
        <span data-cast-text="" role="status" title={text ?? undefined}>{text}</span>
      )}
      <button type="button" aria-label={phase === "failed" ? t.castHide : t.castStop} title={phase === "failed" ? t.castHide : t.castStop} onClick={() => control({ action: "stop" })}>
        <Icon name={phase === "failed" ? "close" : "stop"} />
      </button>
    </div>
  );
}
