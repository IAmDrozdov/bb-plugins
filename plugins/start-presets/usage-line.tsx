// Rows under the composer: usage limits of the provider picked in it.
import { Fragment, useEffect, useState } from "react";
import { useComposer, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { AnimatedHeight } from "./motion";
import { dollars, untilReset, usageProblem, windowLabel, windowValue, type Usage } from "./usage";

const REFRESH_MS = 60_000;
/** When the server is still reading a provider's spend. */
const SPEND_RETRY_MS = 6_000;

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
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = (): Promise<unknown> =>
      rpc.call("usage", { providerId }).then(
        (usage) => {
          if (!live) return;
          setLoaded({ providerId, usage });
          clearTimeout(retry);
          if (usage.spendPending) retry = setTimeout(() => void load(), SPEND_RETRY_MS);
        },
        // A failed read keeps this provider's last numbers on screen.
        () =>
          live &&
          setLoaded((last) => (last?.providerId === providerId ? last : { providerId, usage: { status: "error", windows: [] } })),
      );
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
      clearTimeout(retry);
    };
  }, [rpc, providerId]);

  // Another provider's numbers must not stay on screen while the new ones load.
  const usage = loaded !== null && loaded.providerId === providerId ? loaded.usage : null;
  const problem = usage === null ? null : usageProblem(usage);
  // Every change of the rows' height animates: loading, another provider, a spend row that comes later.
  return (
    <AnimatedHeight>
      <style>{CSS}</style>
      {usage === null || problem !== null ? (
        <p className="min-h-10 px-4 text-xs leading-5 text-muted-foreground">{problem ?? "Загружаю лимиты…"}</p>
      ) : (
        <div className="grid grid-cols-[auto_minmax(2rem,1fr)_auto_auto] items-center gap-x-3 px-4 max-md:gap-x-2 max-md:px-1 max-md:gap-y-1 max-md:[overflow-wrap:anywhere] text-xs leading-5 text-muted-foreground">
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
                <span className="text-right tabular-nums text-foreground">{windowValue(window)}</span>
                <span className="text-right tabular-nums">{untilReset(window.resetsAt, Date.now())}</span>
              </Fragment>
            );
          })}
          {usage.spend ? (
            <>
              <span title="Pay-as-you-go без лимита: деньги сверх плана">Доплата</span>
              <span aria-hidden />
              <span className="text-right tabular-nums text-foreground">{dollars(usage.spend.usedUsdCents)}</span>
              <span className="text-right tabular-nums">{untilReset(usage.spend.resetsAt, Date.now())}</span>
            </>
          ) : null}
        </div>
      )}
    </AnimatedHeight>
  );
}
