// What the «Диск» card shows and what a cleanup may do: shared by the host entry, the server and the page.
import { z } from "zod";

/** safe: checked in the cleanup list; ask: listed unchecked; keep: shown, not offered; protected: never offered. */
export const groupSchema = z.enum(["safe", "ask", "keep", "protected"]);
export type Group = z.infer<typeof groupSchema>;

export const categorySchema = z.enum(["worktree", "docker", "cache", "protected"]);
export type Category = z.infer<typeof categorySchema>;

/**
 * Where an agent harness («factory») keeps its runs and how it names the containers of a stand; both are settings.
 * A run is `<root>/<runsFolder>/runs/<KEY>/` with record.json and worktrees/<repo>; stand `task12` belongs to run TASK-12.
 */
export const layoutSchema = z
  .object({
    runsFolder: z.string().regex(/^(?!\.{1,2}$)[A-Za-z0-9._-]{1,64}$/),
    standPrefixes: z.array(z.string().regex(/^[a-z]{1,20}$/)).max(10),
    /** Where transcripts are copied to, absolute or from `~/`; empty: nowhere. */
    archive: z.string().regex(/^$|^~?(\/(?!\.{0,2}(\/|$))[^/\0\n]+){1,40}$/),
  })
  .strict();
export type Layout = z.infer<typeof layoutSchema>;

/** The archive folder as an absolute path; null when there is none. */
export const archiveFolder = ({ archive }: Pick<Layout, "archive">, home: string): string | null =>
  archive === "" ? null : archive.startsWith("~/") ? home + archive.slice(1) : archive;

const name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/);
const absolute = z.string().min(2).max(4096).startsWith("/");

/** Everything a cleanup can do. Each kind maps to fixed commands in disk-guard.ts; nothing else runs. */
export const actionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("worktree"), repo: absolute, path: absolute, head: z.string().regex(/^[0-9a-f]{40}$/) }).strict(),
  // Checked-out submodules: git removes it only with --force, allowed after every submodule passed its checks.
  z.object({ kind: z.literal("worktree-submodules"), repo: absolute, path: absolute, head: z.string().regex(/^[0-9a-f]{40}$/) }).strict(),
  z.object({ kind: z.literal("worktree-prune"), repo: absolute }).strict(),
  // A stand whose containers are gone leaves volumes only: then `names` is empty, never both.
  z
    .object({ kind: z.literal("containers"), names: z.array(name).max(50), volumes: z.array(name).max(50) })
    .strict()
    .refine((action) => action.names.length + action.volumes.length > 0),
  z.object({ kind: z.literal("volume"), name }).strict(),
  z.object({ kind: z.literal("image"), id: z.string().regex(/^sha256:[0-9a-f]{64}$/) }).strict(),
  z.object({ kind: z.literal("docker-builder") }).strict(),
  z.object({ kind: z.literal("docker-dangling") }).strict(),
  z.object({ kind: z.literal("cache"), id: z.enum(["uv", "npm", "pnpm", "yarn", "pip", "go", "brew"]) }).strict(),
]);
export type Action = z.infer<typeof actionSchema>;
export type WorktreeAction = Extract<Action, { kind: "worktree" | "worktree-submodules" }>;
export const isWorktreeAction = (action: Action | null | undefined): action is WorktreeAction =>
  action?.kind === "worktree" || action?.kind === "worktree-submodules";

export const itemSchema = z.object({
  id: z.string(),
  category: categorySchema,
  /** The row of the «кто что занимает» chart the item counts toward. */
  area: z.string(),
  title: z.string(),
  /** A path or names, for the second line. */
  detail: z.string(),
  bytes: z.number(),
  group: groupSchema,
  /** Why the item is in its group, in Russian, the deciding reason first. */
  reasons: z.array(z.string()),
  /** The facts a cleanup checks again before acting; a change since the scan refuses the item. */
  fingerprint: z.string(),
  action: actionSchema.nullable(),
});
export type DiskItem = z.infer<typeof itemSchema>;

export const areaSchema = z.object({
  id: z.string(),
  title: z.string(),
  category: categorySchema,
  safe: z.number(),
  ask: z.number(),
  keep: z.number(),
  protected: z.number(),
});
export type Area = z.infer<typeof areaSchema>;

export const scanSchema = z.object({
  scannedAt: z.number(),
  disk: z.object({ total: z.number(), used: z.number(), free: z.number() }).nullable(),
  items: z.array(itemSchema),
  areas: z.array(areaSchema),
  /** What the scan could not read, in Russian: Docker stopped, gh signed out, a folder unreadable. */
  warnings: z.array(z.string()),
});
export type DiskScan = z.infer<typeof scanSchema>;

export const cleanOutcomeSchema = z.enum(["removed", "refused", "failed"]);
export const cleanResultSchema = z.object({
  id: z.string(),
  title: z.string(),
  outcome: cleanOutcomeSchema,
  message: z.string(),
  bytes: z.number(),
});
export type CleanResult = z.infer<typeof cleanResultSchema>;

/** Sum of an area's bytes in every group. */
export const areaBytes = (area: Area) => area.safe + area.ask + area.keep + area.protected;

export const GB = 1024 ** 3;
/** «4,4 ГБ», «820 МБ». */
export function formatBytes(bytes: number): string {
  if (bytes >= GB) return `${(bytes / GB).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} ГБ`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2).toLocaleString("ru-RU")} МБ`;
  if (bytes > 0) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
  return "0";
}
