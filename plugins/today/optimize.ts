// «Оптимизировать» on the server: asks the running-now plugin what can be let go, adds the numbers, passes the choice on.
import { z } from "zod";
import { buildOptimize, modeSchema, NOT_AVAILABLE, optimizeViewSchema, presetModes, presetSchema, reliefSchema, type OptimizeView } from "./optimize-model";
import type { Snapshot } from "./system";

/** `working`: as the page showed the thread. `byHand`: switched by the user, not by a preset. */
const choiceSchema = z.object({ id: z.string().min(1).max(300), mode: modeSchema, working: z.boolean().optional(), byHand: z.boolean().optional() }).strict();
const startedSchema = z.object({ started: z.boolean() });
export const optimizeStateSchema = z.object({
  available: z.boolean(),
  game: z.object({ key: z.string(), name: z.string() }).nullable(),
  on: z.object({ since: z.number(), game: z.string().nullable() }).nullable(),
  busy: z.boolean(),
});
export type OptimizeState = z.infer<typeof optimizeStateSchema>;

export const optimizeRpc = {
  optimize_view: { input: z.null(), output: optimizeViewSchema },
  /** Cheap: whether a game runs and the mode is on. */
  optimize_state: { input: z.null(), output: optimizeStateSchema },
  /** A choice made on the page, or one of the two ready ones. */
  optimize_apply: { input: z.object({ choices: z.array(choiceSchema).min(1).max(1_000).nullable(), preset: presetSchema.nullable() }).strict(), output: startedSchema },
  /** Null brings everything back. */
  optimize_undo: { input: z.object({ ids: z.array(z.string().max(300)).max(1_000).nullable() }).strict(), output: startedSchema },
};

export interface OptimizeDeps {
  /** Calls the running-now plugin. */
  call: <T>(method: string, input: unknown, output: z.ZodType<T>) => Promise<T>;
  /** `shares`: the video card per process at once, for a second longer. */
  snapshot: (options: { shares: boolean }) => Promise<Snapshot | null>;
}

/** The running-now plugin is not there, is turned off, or is older than the game mode. */
const isAbsent = (error: unknown) => ["plugin_not_found", "plugin_not_running", "unknown_method"].includes(String((error as { code?: unknown } | null)?.code));

export function createOptimize({ call, snapshot }: OptimizeDeps) {
  async function view(shares = false): Promise<OptimizeView> {
    const [relief, now] = await Promise.all([
      call("relief", null, reliefSchema).catch((error: unknown) => {
        if (isAbsent(error)) return null;
        throw error;
      }),
      snapshot({ shares }),
    ]);
    return relief === null ? NOT_AVAILABLE : buildOptimize(relief, now);
  }
  return {
    view: () => view(),
    async state(): Promise<OptimizeState> {
      try {
        return { available: true, ...(await call("relief_state", null, optimizeStateSchema.omit({ available: true }))) };
      } catch (error) {
        if (isAbsent(error)) return { available: false, game: null, on: null, busy: false };
        throw error;
      }
    },
    async apply({ choices, preset }: { choices: z.infer<typeof choiceSchema>[] | null; preset: "work" | "game" | null }) {
      // What is written down as «before» needs the video card too, also from the hint, where nobody has looked yet.
      const now = await view(true);
      const wanted = choices ?? (preset === null ? [] : presetModes(now.items, preset));
      if (!wanted.some((choice) => choice.mode !== "keep")) return { started: false };
      return call("relief_apply", { choices: wanted, before: now.load }, startedSchema);
    },
    undo: ({ ids }: { ids: string[] | null }) => call("relief_undo", { ids }, startedSchema),
  };
}
