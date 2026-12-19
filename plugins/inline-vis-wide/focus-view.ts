// Full-window view of a chat document: the top layer covers the sidebar, chat and composer.
// The element stays where it is in the DOM, so its iframe is not reloaded.

export type FocusView = {
  /** Animates back to the chat card. */
  collapse: () => Promise<void>;
  /** Leaves the top layer at once. */
  dispose: () => void;
};

/** Keeps Tab and typing out of everything the view covers. */
function makeInert(element: HTMLElement): Element[] {
  const covered: Element[] = [];
  for (let node: Element = element; node !== document.body && node.parentElement; node = node.parentElement) {
    for (const sibling of Array.from(node.parentElement.children)) {
      if (sibling === node || sibling.hasAttribute("inert")) continue;
      sibling.setAttribute("inert", "");
      covered.push(sibling);
    }
  }
  return covered;
}

/** Only the visible part of a long card should lift over the composer. */
function cardClip(element: HTMLElement): string {
  const rect = element.getBoundingClientRect();
  const viewport = element.closest("[data-page-scroll-viewport]");
  const composer = viewport?.parentElement?.querySelector("[data-promptbox]");
  const top = viewport?.getBoundingClientRect().top ?? 0;
  const bottom = composer?.getBoundingClientRect().top || window.innerHeight;
  return `inset(${Math.max(0, top - rect.top)}px 0 ${Math.max(0, rect.bottom - bottom)}px round 10px)`;
}

function transitionAnimations(): Animation[] {
  return document.getAnimations().filter((a) =>
    (a.effect as KeyframeEffect | null)?.pseudoElement?.startsWith("::view-transition"));
}

export function openFocusView(element: HTMLElement): FocusView {
  const holder = element.parentElement!;
  const minHeight = holder.style.minHeight;
  const height = element.style.height;
  let lifted = false;
  let covered: Element[] = [];
  let active: ViewTransition | undefined;
  let disposed = false;
  let closing: Promise<void> | undefined;

  function expand() {
    if (disposed || !element.isConnected) return;
    holder.style.minHeight = `${element.offsetHeight}px`;
    element.setAttribute("popover", "manual");
    element.showPopover();
    lifted = true;
  }

  function restore() {
    if (!lifted) return;
    lifted = false;
    element.removeAttribute("popover");
    // The host can rewrite the height while a 100vh preview fills the window.
    element.style.height = height;
    holder.style.minHeight = minHeight;
  }

  // Toggling inert restyles the whole app, so it runs outside the animated frames.
  function settle(opening: boolean) {
    if (opening && lifted && !closing && !disposed) covered = makeInert(element);
    if (!opening) release();
  }

  function release() {
    covered.forEach((node) => node.removeAttribute("inert"));
    covered = [];
  }

  async function move(opening: boolean) {
    const update = opening ? expand : restore;
    if (
      !element.isConnected ||
      !document.startViewTransition ||
      !CSS.supports("selector(:active-view-transition-type(bb-doc-close))") ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      update();
      settle(opening);
      return;
    }

    const clip = cardClip(opening ? element : holder);
    const name = element.style.viewTransitionName;
    element.style.viewTransitionName = "bb-chat-document";
    const transition = document.startViewTransition({
      types: [opening ? "bb-doc-open" : "bb-doc-close"],
      update,
    });
    active = transition;
    let mask: Animation | undefined;
    try {
      // Only the snapshot needs the measured inset. A custom property on
      // :root would invalidate inherited styles in the entire application.
      await transition.ready;
      if (disposed) return;
      const root = document.documentElement;
      const group = document.getAnimations().find((a) =>
        (a.effect as KeyframeEffect | null)?.pseudoElement === "::view-transition-group(bb-chat-document)");
      const timing = group?.effect?.getTiming();
      if (group && timing) {
        const full = "inset(0px round 0px)";
        mask = root.animate({ clipPath: opening ? [clip, full] : [full, clip] }, {
          pseudoElement: "::view-transition-image-pair(bb-chat-document)",
          duration: timing.duration,
          easing: (group.effect as KeyframeEffect).getKeyframes()[0]?.easing ?? timing.easing,
          fill: "both",
        });
        if (group.startTime !== null) mask.startTime = group.startTime;
      }
    } catch {
      // Even if capture is skipped, the browser still performs the update.
    } finally {
      await transition.finished.catch(() => undefined);
      mask?.cancel();
      if (active === transition) active = undefined;
      element.style.viewTransitionName = name;
      settle(opening);
    }
  }

  const opening = move(true);
  async function close() {
    const transition = active;
    if (transition) {
      await transition.ready.catch(() => undefined);
      if (disposed) return;
      const animations = transitionAnimations();
      if (transition === active && animations.some((a) => a.playState === "running")) {
        // Reversing from time 0 rewinds to the end and replays the whole opening.
        if (animations.every((a) => !Number(a.currentTime))) {
          transition.skipTransition();
          restore();
        } else {
          // Reverse all layers together. The original snapshots still exist.
          for (const animation of animations) animation.reverse();
          await opening;
          restore();
        }
        await opening;
        return;
      }
    }
    await opening;
    if (!disposed) await move(false);
  }

  return {
    collapse() {
      return closing ??= close();
    },
    dispose() {
      disposed = true;
      active?.skipTransition();
      restore();
      release();
    },
  };
}
