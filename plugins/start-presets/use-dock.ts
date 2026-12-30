// Puts the number on the bb icon in the Dock. Only the desktop app has one; a browser has no `bbDesktop`.
import { useEffect } from "react";
import { useSettings } from "@get-bb/plugin-sdk/app";
import type { ActivityThread } from "./activity";
import { dockReport, isDockMode, reportLast, type DockReport } from "./dock";

type DesktopWindow = Window & { bbDesktop?: { setAttentionThreads?: (report: DockReport) => void } };

/** `threads` is a new array after each change of bb's list, also when the number stays the same: bb reports then too. */
export function useDockBadge(threads: readonly ActivityThread[], isLoaded: boolean): void {
  const mode = useSettings().values?.dockBadge;
  useEffect(() => {
    const desktop = (window as DesktopWindow).bbDesktop;
    if (desktop?.setAttentionThreads === undefined || !isLoaded || !isDockMode(mode)) return;
    const report = dockReport(threads, mode);
    return reportLast(() => desktop.setAttentionThreads?.(report));
  }, [threads, isLoaded, mode]);
}
