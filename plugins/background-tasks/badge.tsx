// The fallback: a count of running commands and agents on the thread row's metadata line.
import type { ExperimentalThreadRowMetadataProps } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import type { Strings } from "./strings";
import { useStrings } from "./use-strings";

export function badgeLabel(commands: number, agents: number, t: Strings): string {
  const parts: string[] = [];
  if (commands > 0) parts.push(t.commandCount(commands));
  if (agents > 0) parts.push(t.agentCount(agents));
  return parts.join(", ");
}

export function BackgroundBadge({ thread }: ExperimentalThreadRowMetadataProps) {
  const t = useStrings();
  const { backgroundCommands: commands, backgroundAgents: agents } = thread.activity;
  if (commands + agents === 0) return null;
  const label = badgeLabel(commands, agents, t);
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] leading-none text-muted-foreground tabular-nums" title={label} aria-label={label} role="img">
      {commands > 0 ? (
        <span className="inline-flex items-center gap-0.5">
          <Icon name="Terminal" className="size-3" aria-hidden="true" />
          {commands}
        </span>
      ) : null}
      {agents > 0 ? (
        <span className="inline-flex items-center gap-0.5">
          <Icon name="Bot" className="size-3" aria-hidden="true" />
          {agents}
        </span>
      ) : null}
    </span>
  );
}
