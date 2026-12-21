// One run in bb's list: the verdict and its proof in two lines, everything else behind a chevron.
import { useId, useState } from "react";
import { ActivityMotion } from "@/components/ui/activity-motion";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { AnimatedHeight } from "./motion";
import { RunDetails } from "./run-view";
import type { Row } from "./runs-overlay";
import { FOCUS, MOTION, TONE_TEXT } from "./ui";
import { rowText } from "./verdict";

export function RunRow({ run, fixes, guests, open, onToggle }: Row & { open: boolean; onToggle: (open: boolean) => void }) {
  const { title, line, tone, icon, spin } = rowText(run, [...guests, ...fixes], open);
  const body = useId();
  const [initially] = useState(open);
  // The body is built at the first opening and stays.
  const [built, setBuilt] = useState(open);
  if (open && !built) setBuilt(true);
  return (
    <div className="@container mx-2 mb-2 overflow-hidden rounded-md bg-surface-recessed/70 text-foreground">
      <AnimatedHeight>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={built ? body : undefined}
          onClick={() => onToggle(!open)}
          className={cn("flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-md px-3 py-2 text-left hover:bg-state-hover pointer-coarse:min-h-11", FOCUS)}
        >
          <ActivityMotion motion="spin" active={spin} icon={icon} iconClassName={cn("mt-0.5 size-4 transition-colors", MOTION, TONE_TEXT[tone])} aria-hidden />
          <span className="min-w-0 flex-1">
            <span className={cn("block break-words text-sm leading-5", !open && "line-clamp-2", tone === "bad" && "text-destructive-text", tone !== "good" && "font-medium")}>{title}</span>
            {line === "" ? null : <span className={cn("block break-words text-xs leading-5 text-muted-foreground", !open && "line-clamp-2")}>{line}</span>}
          </span>
          <Icon name="ChevronRight" aria-hidden className={cn("mt-[3px] size-3.5 shrink-0 text-subtle-foreground transition-transform", MOTION, open && "rotate-90")} />
        </button>
        {built ? (
          <AnimatedHeight collapsed={!open} fromZero={!initially}>
            <div id={body}>
              <RunDetails id={run.id} guests={guests} />
            </div>
          </AnimatedHeight>
        ) : null}
      </AnimatedHeight>
    </div>
  );
}
