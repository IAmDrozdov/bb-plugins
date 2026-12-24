// The three notification modes, kept in the settings of bb's push-notifications plugin; see README.md.
import { z } from "zod";

export const NOTIFY = "notify";
export const modeSchema = z.enum(["all", "blocked", "off"]);
export type NotifyMode = z.infer<typeof modeSchema>;

export const notifySettingsSchema = z.object({
  mobileEnabled: z.boolean(),
  webEnabled: z.boolean(),
  desktopEnabled: z.boolean(),
  defaultLevel: z.string(),
  childLevel: z.string(),
});
export type NotifySettings = z.infer<typeof notifySettingsSchema>;

const MUTED = "muted";
const NO_CHANNELS = { mobileEnabled: false, webEnabled: false, desktopEnabled: false };
const ALL_CHANNELS = { mobileEnabled: true, webEnabled: true, desktopEnabled: true };
const isSilent = (settings: NotifySettings) => !settings.mobileEnabled && !settings.webEnabled && !settings.desktopEnabled;

/** What the user had before the switch left "all", and the mode it wrote over that. */
export const savedSchema = z.object({ mode: modeSchema.exclude(["all"]), own: notifySettingsSchema });
export type Saved = z.infer<typeof savedSchema>;

function written(mode: NotifyMode, own: NotifySettings): NotifySettings {
  if (mode === "off") return { ...own, ...NO_CHANNELS };
  // bb itself stays silent in "blocked": it would notify within two seconds and knows nothing of forms.
  return mode === "blocked" ? { ...own, defaultLevel: MUTED, childLevel: MUTED } : own;
}

/** Read from the settings themselves, so a change made on bb's own settings page is seen too. */
export function modeOf(now: NotifySettings, saved: Saved | null): NotifyMode {
  if (isSilent(now)) return "off";
  return saved?.mode === "blocked" && now.defaultLevel === MUTED && now.childLevel === MUTED ? "blocked" : "all";
}

/** The user's own settings: a value this switch wrote goes back, one changed by hand since then stays. */
function ownSettings(now: NotifySettings, saved: Saved | null): NotifySettings {
  if (saved === null) return now;
  const wrote = written(saved.mode, saved.own);
  const keep = <K extends keyof NotifySettings>(key: K) => (now[key] === wrote[key] ? saved.own[key] : now[key]);
  return {
    mobileEnabled: keep("mobileEnabled"),
    webEnabled: keep("webEnabled"),
    desktopEnabled: keep("desktopEnabled"),
    defaultLevel: keep("defaultLevel"),
    childLevel: keep("childLevel"),
  };
}

export function switchMode(mode: NotifyMode, now: NotifySettings, saved: Saved | null): { next: NotifySettings; saved: Saved | null } {
  const mine = ownSettings(now, saved);
  // Switched on again with every channel off by hand: without a channel the click would do nothing.
  const own = mode !== "off" && isSilent(mine) ? { ...mine, ...ALL_CHANNELS } : mine;
  return { next: written(mode, own), saved: mode === "all" ? null : { mode, own } };
}

/** The user left the mode on bb's settings page: the levels it wrote go back, the channels stay as the user set them. */
export function leaveMode(now: NotifySettings, saved: Saved): NotifySettings {
  const { defaultLevel, childLevel } = ownSettings(now, saved);
  return { ...now, defaultLevel, childLevel };
}

export type Reason = "question" | "error" | "form";
export const threadLevelSchema = z.object({ own: z.string(), ancestorCap: z.object({ level: z.string() }).nullable() });
export type ThreadLevel = z.infer<typeof threadLevelSchema>;

/** Whether this plugin notifies: a thread with a level of its own is bb's to notify, except for forms, which bb cannot see. */
export function isOurs(reason: Reason, level: ThreadLevel | undefined): boolean {
  const own = level?.own ?? "inherit";
  const cap = level?.ancestorCap?.level;
  if (own === MUTED || cap === MUTED) return false;
  if (own === "inherit") return true;
  return reason === "form" && (own === "input-only" || cap === "input-only");
}
