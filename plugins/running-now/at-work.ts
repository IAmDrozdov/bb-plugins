// Which threads bb's sidebar shows at work.
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

export type SidebarThread = Pick<PluginSidebarThread, "status" | "runtimeStatus" | "activity" | "isArchived">;

const BUSY = new Set<string>(["starting", "active", "stopping", "provisioning", "waiting-for-host"]);

/** In the middle of a turn, or with background work after it. */
export const isAtWork = ({ status, runtimeStatus, activity, isArchived }: SidebarThread): boolean =>
  !isArchived && (BUSY.has(status) || BUSY.has(runtimeStatus) || activity.backgroundAgents + activity.backgroundCommands + activity.workflows > 0);
