// Rows under the composer: usage limits of the provider picked in it.
import { Fragment, useEffect, useState } from "react";
import { useComposer, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { untilReset, usageProblem, windowLabel, type Usage } from "./usage";

const REFRESH_MS = 60_000;

// bb requires a section title and draws it; here it stays for screen readers only.
// bb reserves a large spacer above Recent on the phone and normally mounts
// plugin sections after the entire history. Keep the composer spacer intact.
const CSS = `
[data-testid="root-compose-compact-scroll-content"]:has([id="plugin-homepage:start-presets:usage"]) > [data-testid="root-compose-compact-leading-spacer"] {
  height: 0 !important;
}
[data-testid="root-compose-compact-scroll-content"] > :has(> [data-testid="plugin-homepage-sections"] [id="plugin-homepage:start-presets:usage"]) {
  display: flex;
  flex-direction: column;
}
[data-testid="root-compose-compact-scroll-content"] [data-testid="plugin-homepage-sections"]:has([id="plugin-homepage:start-presets:usage"]) {
  order: -1;
  margin: 8px 0 16px;
}
[data-testid="root-compose-compact-scroll-content"] [id="plugin-homepage:start-presets:usage"] {
  margin-bottom: 12px;
}
[id="plugin-homepage:start-presets:usage"] > h2 { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
[id="plugin-homepage:start-presets:usage"] > h2 ~ * { margin-top: 0; }
`;

function barColor(percent: number): string {
  if (percent >= 90) return "#ef4444";
  return percent >= 75 ? "#f59e0b" : "var(--foreground)";
}

export function UsageRows() {
  const rpc = useRpc<typeof rpcContract>();
  const providerId = useComposer().selection?.providerId;
  const [loaded, setLoaded] = useState<{ providerId: string; usage: Usage } | null>(null);

  useEffect(() => {
    if (providerId === undefined) return;
    let live = true;
    const load = () =>
      rpc.call("usage", { providerId }).then(
        (usage) => live && setLoaded({ providerId, usage }),
        () => live && setLoaded({ providerId, usage: { status: "error", windows: [] } }),
      );
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [rpc, providerId]);

  // Another provider's numbers must not stay on screen while the new ones load.
  const usage = loaded !== null && loaded.providerId === providerId ? loaded.usage : null;
  const problem = usage === null ? null : usageProblem(usage);
  if (usage === null || problem !== null)
    return (
      <p className="min-h-10 px-4 text-xs leading-5 text-muted-foreground">
        <style>{CSS}</style>
        {problem ?? "Загружаю лимиты…"}
      </p>
    );
  return (
    <div className="grid grid-cols-[auto_minmax(2rem,1fr)_auto_auto] items-center gap-x-3 px-4 max-md:gap-x-2 max-md:px-1 max-md:gap-y-1 max-md:[overflow-wrap:anywhere] text-xs leading-5 text-muted-foreground">
      <style>{CSS}</style>
      {usage.windows.map((window) => {
        const percent = Math.round(window.usedPercent);
        return (
          <Fragment key={`${window.kind}/${window.label}`}>
            <span>{windowLabel(window)}</span>
            <span aria-hidden className="h-1 overflow-hidden rounded-full bg-border">
              <span
                className="block h-full rounded-full"
                style={{ width: `${Math.min(100, percent)}%`, background: barColor(percent) }}
              />
            </span>
            <span className="text-right tabular-nums text-foreground">{percent}%</span>
            <span className="text-right tabular-nums">{untilReset(window.resetsAt, Date.now())}</span>
          </Fragment>
        );
      })}
    </div>
  );
}
