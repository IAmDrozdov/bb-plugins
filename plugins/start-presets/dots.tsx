import { Fragment, useState } from "react";
import { useBbNavigate, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { stateOf } from "./activity";
import type { Activity, ThreadState } from "./activity";
import { clusterOf } from "./cluster";

export const STATES: Record<ThreadState, { label: string; color: string; hint: string }> = {
  working: { label: "в работе", color: "#3b82f6", hint: "Работает, в том числе в фоне" },
  waiting: { label: "ждут ответа", color: "#f97316", hint: "Ждёт ответа, в том числе на форму с вопросами, или разрешения" },
  done: { label: "закончили, не открыты", color: "#22c55e", hint: "Закончил, чат не открыт" },
  failed: { label: "с ошибкой", color: "#ef4444", hint: "Ошибка или сбой отправки" },
};
export const ORDER = Object.keys(STATES) as ThreadState[];

export function Cluster({ state, count }: { state: ThreadState; count: number }) {
  if (state === "waiting" || state === "failed") {
    return <span aria-hidden data-start-presets-cluster={state} style={{ backgroundColor: STATES[state].color }}>
      {state === "waiting" ? "?" : "!"}
    </span>;
  }
  const { width, radius, at } = clusterOf(count);
  return (
    <svg data-start-presets-cluster={state} viewBox={`0 0 ${width} 14`} width={width} height="14" fill={STATES[state].color} aria-hidden>
      {at.map(([x, y]) => (
        <circle key={`${x} ${y}`} cx={x} cy={y} r={radius} />
      ))}
    </svg>
  );
}

export function Dots({ activity, summary = false }: { activity: Activity; summary?: boolean }) {
  const shown = ORDER.filter((state) => activity[state] > 0);
  if (shown.length === 0) return null;
  const label = shown.map((state) => `${STATES[state].label}: ${activity[state]}`).join(", ");
  return (
    <span data-start-presets-dots="" role="img" aria-label={label} title={label}>
      {shown.map((state) => (
        <span key={state} data-start-presets-total="">
          <Cluster state={state} count={1} />
          {summary || activity[state] > 1 ? activity[state] : null}
        </span>
      ))}
    </span>
  );
}

export function GroupActivity({ activity, threads }: { activity: Activity; threads: PluginSidebarThread[] }) {
  const navigate = useBbNavigate();
  const [open, setOpen] = useState(false);
  const shown = ORDER.filter(state => activity[state] > 0);
  const title = shown.map(state => STATES[state].label + " · " + activity[state]).join(", ");
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button type="button" data-start-presets-summary="" aria-label={title} title={title}
          onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}>
          <Dots activity={activity} summary />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" mobileTitle="Чаты" className="max-h-[65dvh] w-72 max-w-[90vw] overflow-y-auto">
        {open && shown.map(state => (
          <Fragment key={state}>
            <DropdownMenuLabel className="flex items-center gap-2">
              <Cluster state={state} count={1} />{STATES[state].label} · {activity[state]}
            </DropdownMenuLabel>
            {threads.filter(t => stateOf(t) === state).map(t => (
              <DropdownMenuItem key={t.id} title={t.displayTitle} onSelect={() => navigate.toThread(t.id)}>
                <span className="truncate">{t.displayTitle}</span>
              </DropdownMenuItem>
            ))}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
