// The Threads group bb drops when no active thread is left outside projects: its place and preferences.
import { z } from "zod";

/** The group's key in the sidebar's markup and in the thread list's preferences. */
export const THREADS = "threads";

export const lifecyclesSchema = z.array(z.enum(["active", "archived"])).min(1);
export type Lifecycle = z.infer<typeof lifecyclesSchema>[number];

export const threadsGroupSchema = z.object({
  /** False when the owner hid this group or all empty ones. */
  shown: z.boolean(),
  folded: z.boolean(),
  /** What the list shows: active threads, archived ones or both. */
  lifecycles: lifecyclesSchema,
  sectionOrder: z.array(z.string()),
});
export type ThreadsGroupState = z.infer<typeof threadsGroupSchema>;

/** The group on screen that comes right after Threads in the saved order; undefined puts Threads last. */
export function groupAfterThreads(sectionOrder: readonly string[], onScreen: readonly string[]): string | undefined {
  const at = sectionOrder.indexOf(THREADS);
  if (at === -1) return undefined;
  const after = new Set(sectionOrder.slice(at + 1));
  return onScreen.find((key) => after.has(key));
}
