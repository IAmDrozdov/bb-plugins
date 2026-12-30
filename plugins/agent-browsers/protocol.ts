// What the page in bb and the server say to each other about a browser's screen.
import { z } from "zod";

const at = { x: z.number().finite(), y: z.number().finite() };
const size = z.number().int().min(200).max(4_000);
export const KEYS = ["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;

export const inputSchema = z.discriminatedUnion("t", [
  /** The last picture is on the screen, so the next one may come. */
  z.object({ t: z.literal("shown") }),
  /** The page takes this size, and `scale` pixels of the viewer's screen for each of its own. */
  z.object({ t: z.literal("size"), size: z.object({ width: size, height: size, scale: z.number().min(0.5).max(4) }) }),
  z.object({ t: z.enum(["tap", "down", "move", "up"]), ...at }),
  z.object({ t: z.literal("wheel"), ...at, dx: z.number().finite(), dy: z.number().finite() }),
  z.object({ t: z.literal("type"), erase: z.number().int().min(0).max(2_000), text: z.string().max(4_000) }),
  z.object({ t: z.literal("key"), key: z.enum(KEYS) }),
  z.object({ t: z.literal("go"), url: z.string().max(4_000) }),
  z.object({ t: z.enum(["back", "reload", "new", "copy"]) }),
  z.object({ t: z.enum(["show", "close"]), tab: z.string().max(100) }),
  z.object({ t: z.literal("dialog"), accept: z.boolean() }),
]);
export type ScreenInput = z.infer<typeof inputSchema>;

export interface Tab {
  id: string;
  title: string;
  url: string;
}
export type ScreenMessage =
  | { t: "tabs"; tabs: Tab[]; current: string | null }
  /** `width` and `height` are the page's, in its own pixels: taps are counted in them. */
  | { t: "frame"; type: "jpeg" | "png"; data: string; width: number; height: number }
  /** The tab went to another viewer: a page has one size, so one screen at a time. */
  | { t: "taken" }
  | { t: "dialog"; message: string | null }
  /** What is selected on the page, for the clipboard of the viewer. */
  | { t: "copied"; text: string }
  | { t: "error"; message: string };
