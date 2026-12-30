// A scroll box that follows new content while the reader is at its end.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { useStrings } from "./use-strings";

interface FollowTailProps {
  children: ReactNode;
  /** Changes with the content. */
  version: number;
  label: string;
  /** Without a frame of its own, for a box that already has one. */
  bare?: boolean;
}

export function FollowTail({ children, version, label, bare = false }: FollowTailProps) {
  const t = useStrings();
  const box = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);
  const pinnedRef = useRef(true);
  useLayoutEffect(() => {
    const element = box.current;
    if (element !== null && pinnedRef.current) element.scrollTop = element.scrollHeight;
  }, [version]);
  const onScroll = () => {
    const element = box.current;
    if (element === null) return;
    const atEnd = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
    pinnedRef.current = atEnd;
    setPinned(atEnd);
  };
  const toEnd = () => {
    const element = box.current;
    if (element === null) return;
    pinnedRef.current = true;
    setPinned(true);
    element.scrollTo({ top: element.scrollHeight, behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={box} onScroll={onScroll} className={cn("min-h-0 flex-1 overflow-auto", !bare && "rounded-lg border border-border bg-muted/40")} tabIndex={0} aria-label={label}>
        {children}
      </div>
      <button
        type="button"
        onClick={toEnd}
        tabIndex={pinned ? -1 : 0}
        aria-hidden={pinned || undefined}
        className={cn(
          "absolute bottom-3 right-3 inline-flex cursor-pointer items-center gap-1 rounded-full border border-border bg-background px-2.5 py-1 text-xs text-foreground shadow-sm transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
          pinned ? "pointer-events-none translate-y-1 opacity-0" : "opacity-100",
        )}
      >
        <Icon name="ArrowDown" className="size-3" />
        {t.toEnd}
      </button>
    </div>
  );
}
