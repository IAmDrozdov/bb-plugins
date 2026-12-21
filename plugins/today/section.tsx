// The card every block of the page shares: a heading with actions, then the body; or several as tabs of one card.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/** A value of the page kept in its localStorage, so it survives reloads. */
export function useStored(key: string, fallback: string): [string, (value: string) => void] {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  });
  const store = (next: string) => {
    setValue(next);
    try {
      if (next === fallback) localStorage.removeItem(key);
      else localStorage.setItem(key, next);
    } catch {
      // Storage unavailable: the value just lasts until the page reloads.
    }
  };
  return [value, store];
}

function useCollapsed(id: string): [boolean, (collapsed: boolean) => void] {
  const [value, store] = useStored(`today.collapsed.${id}`, "0");
  return [value === "1", (collapsed) => store(collapsed ? "1" : "0")];
}

// Apple-style motion: a quick start that settles softly, like iOS sheets.
const motion = "duration-[350ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none";
const EASE = "350ms cubic-bezier(0.32,0.72,0,1)";
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

interface Scroller {
  root: HTMLElement | null;
  /** Brings `card` to the top of the page, then calls `open`. */
  reveal: (card: HTMLElement, open: () => void) => void;
  /** The card folded: the room kept below it goes. */
  release: (card: HTMLElement) => void;
}
const ScrollContext = createContext<Scroller | null>(null);

/**
 * The page's scroller. A card that unfolds first rises to the top, then opens downwards; a spacer
 * below the cards gives even the last one room to rise, and shrinks as the content fills it.
 */
export function ScrollPage({ children }: { children: ReactNode }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const setSpacer = useCallback((px: number, animate: boolean) => {
    const node = spacer.current;
    if (node === null) return;
    node.style.transition = animate && !reducedMotion() ? `height ${EASE}` : "none";
    node.style.height = `${px}px`;
  }, []);
  // Only ever shrinks on its own: the page never jumps because the spacer grew.
  const settle = useCallback(() => {
    const node = spacer.current;
    if (root === null || node === null) return;
    const card = anchor.current;
    const gap = card?.isConnected ? node.getBoundingClientRect().top - card.getBoundingClientRect().top : root.clientHeight;
    const next = Math.min(node.offsetHeight, Math.max(0, root.clientHeight - gap));
    if (next < node.offsetHeight) setSpacer(next, true);
  }, [root, setSpacer]);
  useEffect(() => {
    const node = content.current;
    if (node === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(settle);
    observer.observe(node);
    return () => observer.disconnect();
  }, [settle]);
  const scroller = useMemo<Scroller>(
    () => ({
      root,
      reveal(card, open) {
        if (root === null) return open();
        anchor.current = card;
        const top = card.getBoundingClientRect().top - root.getBoundingClientRect().top;
        if (Math.abs(top) < 2) return open();
        setSpacer(Math.max(spacer.current?.offsetHeight ?? 0, root.clientHeight), false);
        const target = root.scrollTop + top;
        if (reducedMotion()) {
          root.scrollTop = target;
          return open();
        }
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          root.removeEventListener("scrollend", finish);
          clearTimeout(timer);
          open();
        };
        // scrollend may not come (an older engine, a scroll cut short): open anyway.
        const timer = setTimeout(finish, 700);
        root.addEventListener("scrollend", finish);
        root.scrollTo({ top: target, behavior: "smooth" });
      },
      release(card) {
        if (anchor.current === card) anchor.current = null;
        settle();
      },
    }),
    [root, setSpacer, settle],
  );
  return (
    <div ref={setRoot} data-testid="page-scroller" className="today-scroll h-full min-h-0 min-w-0 flex-1 overflow-y-auto">
      <ScrollContext.Provider value={scroller}>
        <div ref={content}>{children}</div>
      </ScrollContext.Provider>
      <div ref={spacer} aria-hidden style={{ height: 0 }} />
    </div>
  );
}

/** Folding for a card: unfolding goes through the page's scroller, which first lifts the card to the top. */
function useCardFold(id: string) {
  const [collapsed, setCollapsed] = useCollapsed(id);
  const scroller = useContext(ScrollContext);
  const card = useRef<HTMLElement>(null);
  const pending = useRef(false);
  const open = () => {
    const node = card.current;
    if (!collapsed || pending.current) return;
    if (scroller === null || node === null) return setCollapsed(false);
    pending.current = true;
    scroller.reveal(node, () => {
      pending.current = false;
      setCollapsed(false);
    });
  };
  const toggle = () => {
    if (collapsed) return open();
    setCollapsed(true);
    if (card.current !== null) scroller?.release(card.current);
  };
  return { collapsed, open, toggle, card };
}

/**
 * The header of an open card sticks to the top of the page while its body scrolls under it.
 * `stuck` tells when it does, to draw the edge it then needs.
 */
function useStuck(open: boolean) {
  const root = useContext(ScrollContext)?.root ?? null;
  const sentinel = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const node = sentinel.current;
    if (!open || node === null || root === null || typeof IntersectionObserver === "undefined") {
      setStuck(false);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) setStuck(!entry.isIntersecting && entry.boundingClientRect.top < (entry.rootBounds?.top ?? 0));
      },
      { root },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, root]);
  return { sentinel, stuck };
}

/** The sticky header's look: a card's top while in place, frosted with a hairline once stuck. */
function headerClass(open: boolean, stuck: boolean) {
  return cn(
    `z-20 border-b transition-[border-radius,border-color,background-color] ${motion}`,
    open ? "sticky top-0" : "",
    stuck
      ? "rounded-none border-border/60 bg-card/80 backdrop-blur-xl backdrop-saturate-150"
      : cn("rounded-t-[15px] border-transparent", open ? "bg-card" : "bg-transparent"),
  );
}

/** Set inside a tab of TabbedSection: a Section there drops its own frame and title. */
const InTab = createContext(false);
/** False while a tab of TabbedSection is hidden or its card folded: live content stops polling. */
const TabShown = createContext(true);
export const useTabShown = () => useContext(TabShown);

function FoldButton({ title, collapsed, onClick }: { title: string; collapsed: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={!collapsed}
      aria-label={collapsed ? `Развернуть «${title}»` : `Свернуть «${title}»`}
      onClick={onClick}
      className="-ml-1.5 inline-flex items-center gap-1.5 rounded-md px-1.5 text-left hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Icon
        name="ChevronRight"
        className={cn("size-4 shrink-0 text-muted-foreground transition-transform", motion, !collapsed && "rotate-90")}
      />
      {title}
    </button>
  );
}

const card = "flex min-w-0 flex-col rounded-2xl border border-border/60 bg-card shadow-sm";
/**
 * The body of a card. Its height follows the content through a transition, so folding, a tab
 * switch or a list that grows all animate; it stays mounted while folded.
 */
export function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const node = inner.current;
    if (node === null || typeof ResizeObserver === "undefined") return;
    setHeight(node.offsetHeight);
    const observer = new ResizeObserver(() => setHeight(node.offsetHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      aria-hidden={!open}
      inert={!open}
      style={{ height: open ? (height ?? "auto") : 0 }}
      className={cn(
        `overflow-hidden transition-[height,opacity] ${motion}`,
        open ? "opacity-100" : "opacity-0",
      )}
    >
      <div ref={inner}>{children}</div>
    </div>
  );
}

export function Section({
  title,
  note,
  actions,
  className,
  children,
}: {
  title: string;
  /** Short fact under the title, such as a count. */
  note?: string | null;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const inTab = useContext(InTab);
  const { collapsed, toggle, card: cardRef } = useCardFold(title);
  const { sentinel, stuck } = useStuck(!collapsed && !inTab);
  if (inTab) {
    return (
      <div aria-label={title} className="flex flex-1 flex-col gap-4">
        {note || actions ? (
          <div className="today-subhead flex min-h-8 items-center gap-3">
            <p className="min-w-0 flex-1 text-sm text-muted-foreground">{note}</p>
            <div className="flex shrink-0 items-center gap-1">{actions}</div>
          </div>
        ) : null}
        {children}
      </div>
    );
  }
  return (
    <section ref={cardRef} aria-label={title} className={cn(card, className)}>
      <div ref={sentinel} aria-hidden className="h-0" />
      <div data-stuck={stuck || undefined} className={cn("today-head flex min-h-16 items-start gap-3 px-6 py-5", headerClass(!collapsed, stuck))}>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold leading-6">
            <FoldButton title={title} collapsed={collapsed} onClick={toggle} />
          </h2>
          {note ? <p className="mt-0.5 pl-[22px] text-sm text-muted-foreground">{note}</p> : null}
        </div>
        <div
          className={cn(
            `today-actions flex shrink-0 items-center gap-1 transition-opacity ${motion}`,
            collapsed && "pointer-events-none invisible opacity-0",
          )}
        >
          {actions}
        </div>
      </div>
      <Fold open={!collapsed}>
        <div className="today-body flex flex-col gap-4 px-6 pb-6">{children}</div>
      </Fold>
    </section>
  );
}

/** One card with tabs of Sections; the whole card folds, and the chosen tab is remembered. */
export function TabbedSection({
  id,
  title,
  tabs,
  className,
  panelClassName,
}: {
  id: string;
  /** Names the card for the fold button and screen readers. */
  title: string;
  tabs: { title: string; content: ReactNode }[];
  className?: string;
  /** For each tab's body, such as a minimum height. */
  panelClassName?: string;
}) {
  const { collapsed, open, toggle, card: cardRef } = useCardFold(id);
  const { sentinel, stuck } = useStuck(!collapsed);
  const [stored, setActive] = useStored(`today.tab.${id}`, tabs[0]!.title);
  const active = tabs.some((tab) => tab.title === stored) ? stored : tabs[0]!.title;
  const choose = (tab: string) => {
    setActive(tab);
    open();
  };
  return (
    <section ref={cardRef} aria-label={title} className={cn(card, className)}>
      <div ref={sentinel} aria-hidden className="h-0" />
      <div data-stuck={stuck || undefined} className={cn("today-tabs flex min-h-16 items-center gap-2 px-6 py-5", headerClass(!collapsed, stuck))}>
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={collapsed ? `Развернуть «${title}»` : `Свернуть «${title}»`}
          onClick={toggle}
          className="-ml-1.5 flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Icon
            name="ChevronRight"
            className={cn("size-4 text-muted-foreground transition-transform", motion, !collapsed && "rotate-90")}
          />
        </button>
        <Segmented title={title} tabs={tabs.map((tab) => tab.title)} active={active} onChoose={choose} />
      </div>
      {/* Every tab stays mounted, so a half-typed todo survives a switch. */}
      <Fold open={!collapsed}>
        <InTab.Provider value={true}>
          {tabs.map((tab) => (
            <div
              key={tab.title}
              role="tabpanel"
              aria-label={tab.title}
              hidden={tab.title !== active}
              className={cn("today-body flex-col px-6 pb-6 [&:not([hidden])]:flex", panelClassName)}
            >
              <TabShown.Provider value={!collapsed && tab.title === active}>{tab.content}</TabShown.Provider>
            </div>
          ))}
        </InTab.Provider>
      </Fold>
    </section>
  );
}

/** An Apple-style segmented control: a tray with a thumb that slides to the chosen tab. */
export function Segmented({
  title,
  tabs,
  active,
  onChoose,
  className,
}: {
  title: string;
  tabs: string[];
  active: string;
  onChoose: (tab: string) => void;
  className?: string;
}) {
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const node = buttons.current.get(active);
    if (node === undefined) return;
    const place = () => setThumb({ left: node.offsetLeft, width: node.offsetWidth });
    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    // A neighbouring label can change the offset without resizing this tab.
    buttons.current.forEach((button) => observer.observe(button));
    if (node.parentElement) observer.observe(node.parentElement);
    return () => observer.disconnect();
  }, [active]);
  return (
    <div role="tablist" aria-label={title} className={cn("relative inline-flex min-w-0 rounded-[9px] bg-muted p-0.5", className)}>
      {thumb === null ? null : (
        <span
          aria-hidden
          style={{ left: thumb.left, width: thumb.width }}
          className={cn(
            "absolute inset-y-0.5 rounded-[7px] bg-background shadow-[0_1px_3px_rgba(0,0,0,0.12),0_0_0_0.5px_rgba(0,0,0,0.04)] transition-[left,width]",
            motion,
          )}
        />
      )}
      {tabs.map((tab) => {
        const selected = tab === active;
        return (
          <button
            key={tab}
            ref={(node) => {
              if (node === null) buttons.current.delete(tab);
              else buttons.current.set(tab, node);
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChoose(tab)}
            className={cn(
              "relative z-10 rounded-[7px] px-3.5 py-1 text-[13px] font-medium leading-5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              motion,
              selected ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {tab}
          </button>
        );
      })}
    </div>
  );
}

/** A quiet box for empty and loading states, tall enough to keep the card's shape. */
export function Placeholder({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="flex flex-1 flex-col items-center justify-center gap-4 rounded-lg border border-dashed border-border px-6 py-10 text-center text-sm leading-6 text-muted-foreground"
    >
      {children}
    </div>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm leading-6 text-destructive">
      {children}
    </p>
  );
}
