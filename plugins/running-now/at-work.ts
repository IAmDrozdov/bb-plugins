// Which threads bb's sidebar shows at work, and which wait for the user.
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

export type SidebarThread = Pick<PluginSidebarThread, "status" | "runtimeStatus" | "activity" | "isArchived">;
export type AskingThread = Pick<PluginSidebarThread, "id" | "hasPendingInteraction" | "indicator" | "isArchived" | "isHidden">;

const BUSY = new Set<string>(["starting", "active", "stopping", "provisioning", "waiting-for-host"]);

/** In the middle of a turn, or with background work after it. */
export const isAtWork = ({ status, runtimeStatus, activity, isArchived }: SidebarThread): boolean =>
  !isArchived && (BUSY.has(status) || BUSY.has(runtimeStatus) || activity.backgroundAgents + activity.backgroundCommands + activity.workflows > 0);

/** Orange in the sidebar: a question or an approval in the middle of a turn, or a form at its end (`asking`). */
export const isWaiting = ({ id, hasPendingInteraction, indicator, isArchived, isHidden }: AskingThread, asking: ReadonlySet<string>): boolean =>
  !isArchived && !isHidden && (hasPendingInteraction || indicator === "waiting-for-input" || asking.has(id));
