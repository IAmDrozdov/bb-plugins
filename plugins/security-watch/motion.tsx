// Height changes that animate, and the shared clock for elapsed times.
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const DURATION_MS = 350;

const REDUCE = "(prefers-reduced-motion: reduce)";

function subscribeReduced(update: () => void) {
  const query = window.matchMedia?.(REDUCE);
  query?.addEventListener("change", update);
  return () => query?.removeEventListener("change", update);
}

function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReduced, () => window.matchMedia?.(REDUCE).matches ?? false, () => false);
}

interface AnimatedHeightProps {
  children: ReactNode;
  /** Shrinks to nothing while true; the content stays mounted. */
  collapsed?: boolean;
  /** Grow from nothing on mount instead of appearing at full height. */
  fromZero?: boolean;
}

/** Tells the boxes around that a box inside them is moving by itself. */
const Follow = createContext<() => void>(() => {});

/**
 * A box whose height follows its content through a transition: measured by a ResizeObserver, so any
 * cause of a resize animates. While a box inside it animates, it follows that one frame by frame.
 */
export function AnimatedHeight({ children, collapsed = false, fromZero = false }: AnimatedHeightProps) {
  const inner = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<{ height: number; follow: boolean } | null>(fromZero ? { height: 0, follow: false } : null);
  const reduce = useReducedMotion();
  const followUntil = useRef(0);
  const outer = useContext(Follow);
  const hold = useCallback(() => {
    followUntil.current = performance.now() + DURATION_MS + 50;
    outer();
  }, [outer]);
  useLayoutEffect(() => {
    const element = inner.current;
    if (element === null) return;
    const measure = () => {
      // A detached box measures 0 and would grow in.
      if (!element.isConnected) return;
      const height = element.offsetHeight;
      const follow = performance.now() < followUntil.current;
      setMeasured((before) => (before?.height === height ? before : { height, follow }));
    };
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
  const height = collapsed ? 0 : (measured?.height ?? null);
  const moves = !reduce && measured?.follow !== true;
  const before = useRef(height);
  useLayoutEffect(() => {
    if (before.current !== null && before.current !== height && moves) outer();
    before.current = height;
  }, [height, moves, outer]);
  return (
    <div
      style={{
        height: height ?? undefined,
        opacity: collapsed ? 0 : 1,
        overflow: "hidden",
        transition: moves ? `height ${DURATION_MS}ms ${EASE}, opacity ${DURATION_MS}ms ${EASE}` : "none",
      }}
      aria-hidden={collapsed || undefined}
      inert={collapsed || undefined}
    >
      <Follow.Provider value={hold}>
        <div ref={inner}>
          {children}
        </div>
      </Follow.Provider>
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
