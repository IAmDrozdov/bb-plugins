// The building blocks: cards, rows that unfold, status marks, a confirmation.
import { useState, type ReactNode } from "react";
import { ActivityMotion } from "@/components/ui/activity-motion";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { CompactStep } from "./model";
import { AnimatedHeight } from "./motion";
import { label, own, STATUSES } from "./text";

export const MOTION = "duration-[350ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none";
export const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export type Tone = "good" | "bad" | "warn" | "busy" | "quiet";
export const TONE_TEXT: Record<Tone, string> = {
  good: "text-success-foreground",
  bad: "text-destructive-text",
  warn: "text-warning-text",
  busy: "text-timeline-accent",
  quiet: "text-muted-foreground",
};
const TONE_FILL: Record<Tone, string> = {
  good: "bg-success/15",
  bad: "bg-destructive/12",
  warn: "bg-attention/20",
  busy: "bg-timeline-accent/12",
  quiet: "bg-surface-recessed",
};

export function Card({ children }: { children: ReactNode }) {
  return <section className="min-w-0 overflow-hidden rounded-2xl border border-border/70 bg-card shadow-sm">{children}</section>;
}

export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={cn("inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium leading-4", TONE_FILL[tone], TONE_TEXT[tone])}>{children}</span>;
}

const MARKS: Record<string, { icon: string; tone: Tone }> = {
  ok: { icon: "CircleCheck", tone: "good" },
  failed: { icon: "CircleX", tone: "bad" },
  blocked: { icon: "Unavailable", tone: "bad" },
  running: { icon: "Loading", tone: "busy" },
  waiting: { icon: "Clock", tone: "warn" },
  pending: { icon: "Circle", tone: "quiet" },
  skipped: { icon: "Minus", tone: "quiet" },
};

/** The state of a check, a step, a gate or a source. */
export function Mark({ status }: { status: string }) {
  const { icon, tone } = own(MARKS, status) ?? { icon: "CircleQuestion", tone: "quiet" };
  return (
    <ActivityMotion
      motion="spin"
      active={status === "running"}
      icon={icon}
      role="img"
      aria-label={label(STATUSES, status)}
      iconClassName={cn("size-4", TONE_TEXT[tone], status === "pending" && "opacity-50")}
    />
  );
}

const DOTS: Record<string, string> = {
  ok: "bg-success",
  failed: "bg-destructive",
  running: "bg-timeline-accent bb-motion-pulse",
  waiting: "bg-attention",
  skipped: "bg-border",
};

/** A fix's whole pipeline as a strip: one mark per step, a gap between the fix and its CI/CD. */
export function Strip({ steps }: { steps: readonly CompactStep[] }) {
  if (steps.length === 0) return null;
  const done = steps.filter((step) => step.status === "ok").length;
  return (
    <span role="img" aria-label={`Шаги: ${done} из ${steps.length}`} className="inline-flex shrink-0 items-center gap-[3px]">
      {steps.map((step, index) => (
        <span
          key={index}
          title={`${step.title}: ${label(STATUSES, step.status)}`}
          className={cn(
            "h-1.5 w-3 rounded-full transition-colors",
            MOTION,
            own(DOTS, step.status) ?? "bg-muted-foreground/25",
            index > 0 && step.group !== steps[index - 1]!.group && "ml-1.5",
          )}
        />
      ))}
    </span>
  );
}

/** A row that unfolds. Its body is built at the first opening and stays. */
export function Unfold({
  title,
  summary,
  open: initially = false,
  mark,
  nested = false,
  children,
}: {
  title: ReactNode;
  summary?: ReactNode;
  open?: boolean;
  mark?: ReactNode;
  /** A row inside a section rather than a section. */
  nested?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(initially);
  const [built, setBuilt] = useState(initially);
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setBuilt(true);
          setOpen(!open);
        }}
        className={cn(
          "flex w-full min-w-0 cursor-pointer items-center gap-3 text-left hover:bg-state-hover pointer-coarse:min-h-11",
          FOCUS,
          nested ? "rounded-md px-2 py-1" : "px-3 py-2",
        )}
      >
        {mark}
        <span className={cn("min-w-0 text-sm leading-5", nested && "text-muted-foreground")}>{title}</span>
        <span className="min-w-0 flex-1 text-right text-xs leading-5 text-muted-foreground">{summary}</span>
        <Icon name="ChevronRight" aria-hidden className={cn("size-3.5 shrink-0 text-subtle-foreground transition-transform", MOTION, open && "rotate-90")} />
      </button>
      {built ? (
        <AnimatedHeight collapsed={!open} fromZero={!initially}>
          {children}
        </AnimatedHeight>
      ) : null}
    </div>
  );
}

export function Problem({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p role="alert" className={cn("whitespace-pre-wrap break-words text-sm leading-5 text-destructive-text", className)}>
      {children}
    </p>
  );
}

/** A quiet line for loading and for "there is nothing here". */
export function Quiet({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="px-3 py-3 text-sm leading-5 text-muted-foreground">
      {children}
    </p>
  );
}

/** An address from a record: already checked to be `https:`, opened in a new tab. */
export function Outside({ href, children }: { href: string | null; children: ReactNode }) {
  if (href === null || !href.startsWith("https://")) return <>{children}</>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-baseline gap-1 break-all text-timeline-accent underline-offset-4 hover:underline">
      {children}
      <Icon name="ArrowUpRight" aria-hidden className="size-3 shrink-0 self-center" />
    </a>
  );
}

export function Confirm({
  open,
  title,
  text,
  action,
  destructive = false,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  text: ReactNode;
  action: string;
  destructive?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next: boolean) => (next ? undefined : onClose())}>
      <DialogContent className="max-w-md" hideCloseButton>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="leading-6">{text}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" className="pointer-coarse:h-11" onClick={onClose}>
            Отмена
          </Button>
          <Button type="button" variant={destructive ? "destructive" : "default"} className="pointer-coarse:h-11" onClick={onConfirm}>
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
