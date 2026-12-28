// A small card in the corner: a game has started, or the game is over and things can go back.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { message } from "./live";
import { useStored } from "./section";
import type { OptimizeState, rpcContract } from "./server";

const POLL_MS = 15_000;
/** The page opens «Оптимизировать» when it finds this, or hears it while already open. */
export const OPEN_KEY = "today.optimize.open";
export const OPEN_EVENT = "today-optimize-open";

/** The page itself is open: the card in the corner would only repeat it. */
let covered = 0;
const watchers = new Set<() => void>();
export function coverHint(): () => void {
  const add = (by: number) => {
    covered += by;
    for (const tell of watchers) tell();
  };
  add(1);
  return () => add(-1);
}
const watchCover = (tell: () => void) => {
  watchers.add(tell);
  return () => void watchers.delete(tell);
};

export type Hint = { kind: "start" | "end"; key: string; game: string };
/** `goneFor`: looks in a row without the game; one alone can be a restart of it. */
export function hintFor(state: OptimizeState, goneFor: number, dismissed: string): Hint | null {
  if (!state.available || state.busy) return null;
  const hint: Hint | null =
    state.on === null
      ? state.game === null ? null : { kind: "start", key: `start:${state.game.key}`, game: state.game.name }
      : state.on.game === null || state.game !== null || goneFor < 2 ? null : { kind: "end", key: `end:${state.on.since}`, game: state.on.game };
  return hint === null || hint.key === dismissed ? null : hint;
}

export function OptimizeHint() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [state, setState] = useState<OptimizeState | null>(null);
  const [dismissed, dismiss] = useStored("today.optimize.dismissed", "");
  const [failed, setFailed] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const gone = useRef(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const loop = async () => {
      if (document.visibilityState === "visible") {
        // A failed look changes nothing: the next one tells.
        const next = await rpc.call("optimize_state").catch(() => null);
        if (next !== null && !stopped) {
          gone.current = next.game === null ? gone.current + 1 : 0;
          setState(next);
        }
      }
      if (!stopped) timer = setTimeout(() => void loop(), POLL_MS);
    };
    void loop();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [rpc]);

  const isCovered = useSyncExternalStore(watchCover, () => covered > 0);
  const hint = state === null || isCovered ? null : hintFor(state, gone.current, dismissed);
  if (hint === null) return null;
  const act = async () => {
    setActing(true);
    setFailed(null);
    try {
      await (hint.kind === "start" ? rpc.call("optimize_apply", { choices: null, preset: "work" }) : rpc.call("optimize_undo", { ids: null }));
      dismiss(hint.key);
    } catch (cause) {
      setFailed(message(cause));
    }
    setActing(false);
  };
  const open = () => {
    try {
      localStorage.setItem("today.tab.system", "Нагрузка");
      localStorage.setItem(OPEN_KEY, "1");
    } catch {
      // Without storage the page opens as it was left.
    }
    dismiss(hint.key);
    window.dispatchEvent(new Event(OPEN_EVENT));
    navigate.toPluginPanel("today");
  };
  return (
    <aside aria-label="Режим игры" className="today-opt-hint fixed bottom-4 right-4 z-40 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-border/60 bg-card p-4 text-card-foreground shadow-lg">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{hint.kind === "start" ? `Запущена ${hint.game}` : `${hint.game} закрыта`}</p>
          <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">
            {hint.kind === "start" ? "Освободить компьютер? Работающие треды продолжат, но медленнее." : "Вернуть всё, как было до игры?"}
          </p>
          {failed === null ? null : <p role="alert" className="mt-1 text-xs text-destructive">{failed}</p>}
        </div>
        <button type="button" aria-label="Скрыть" onClick={() => dismiss(hint.key)} className="-mr-1 -mt-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Icon name="X" className="size-3.5" />
        </button>
      </div>
      <div className="mt-3 flex gap-2">
        <Button size="sm" disabled={acting} onClick={() => void act()}>
          {hint.kind === "start" ? "Освободить" : "Вернуть всё"}
        </Button>
        <Button size="sm" variant="ghost" onClick={open}>
          {hint.kind === "start" ? "Выбрать, что" : "Показать"}
        </Button>
      </div>
    </aside>
  );
}
