// Activity dots, colored by state: a cluster per state, on thread rows and group headers alike.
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
  const { width, radius, at } = clusterOf(count);
  return (
    <svg data-start-presets-cluster={state} viewBox={`0 0 ${width} 14`} width={width} height="14" fill={STATES[state].color} aria-hidden>
      {at.map(([x, y]) => (
        <circle key={`${x} ${y}`} cx={x} cy={y} r={radius} />
      ))}
    </svg>
  );
}

export function Dots({ activity }: { activity: Activity }) {
  const shown = ORDER.filter((state) => activity[state] > 0);
  if (shown.length === 0) return null;
  const label = shown.map((state) => `${STATES[state].label}: ${activity[state]}`).join(", ");
  return (
    <span data-start-presets-dots="" role="img" aria-label={label} title={label}>
      {shown.map((state) => (
        <Cluster key={state} state={state} count={activity[state]} />
      ))}
    </span>
  );
}
