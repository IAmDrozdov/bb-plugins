// Height changes that animate, and the shared clock for elapsed times.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";

export const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
export const DURATION_MS = 350;

const REDUCE = "(prefers-reduced-motion: reduce)";

function subscribeReduced(update: () => void) {
  const query = window.matchMedia?.(REDUCE);
  query?.addEventListener("change", update);
  return () => query?.removeEventListener("change", update);
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, () => window.matchMedia?.(REDUCE).matches ?? false, () => false);
}

interface AnimatedHeightProps {
  children: ReactNode;
  /** Shrinks to nothing while true; the content stays mounted. */
  collapsed?: boolean;
  /** Grow from nothing on mount instead of appearing at full height. */
  fromZero?: boolean;
  /** Show at most this many pixels of the content. */
  limit?: number;
  /** Scroll what the limit cuts off. */
  scroll?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** A box whose height follows its content through a transition: measured by a ResizeObserver, so any cause of a resize animates. */
export function AnimatedHeight({ children, collapsed = false, fromZero = false, limit, scroll = false, className, style }: AnimatedHeightProps) {
  const inner = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<number | null>(fromZero ? 0 : null);
  const reduce = useReducedMotion();
  useLayoutEffect(() => {
    const element = inner.current;
    if (element === null) return;
    // A portal's host may be attached only after this effect: a detached box measures 0 and would grow in.
    const measure = () => element.isConnected && setMeasured(element.offsetHeight);
    // A box that grows from zero first paints at zero, so the transition has a start.
    const frame = fromZero ? requestAnimationFrame(measure) : (measure(), 0);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
    // fromZero only matters for the first paint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const height = collapsed ? 0 : measured === null || limit === undefined ? measured : Math.min(measured, limit);
  return (
    <div
      className={className}
      style={{
        ...style,
        height: height === null ? undefined : height,
        overflow: scroll && !collapsed && limit !== undefined && measured !== null && measured > limit ? "hidden auto" : "hidden",
        transition: reduce ? "none" : `height ${DURATION_MS}ms ${EASE}`,
      }}
      aria-hidden={collapsed || undefined}
      inert={collapsed || undefined}
    >
      <div ref={inner}>{children}</div>
    </div>
  );
}

// One clock for every elapsed time on screen; it ticks only while something reads it.
let now = Date.now();
const readers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribeClock(update: () => void) {
  readers.add(update);
  if (timer === null) {
    // The clock slept while nobody read it; React re-reads the snapshot after subscribing.
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const reader of readers) reader();
    }, 1000);
  }
  return () => {
    readers.delete(update);
    if (readers.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function useNow(): number {
  return useSyncExternalStore(subscribeClock, () => now, () => now);
}

/** True once, after the first frame: lets an element mount in its "from" state and then transition. */
export function useMounted(): boolean {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return mounted;
}
