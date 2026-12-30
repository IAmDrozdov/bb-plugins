// What the note says, in English and Russian. The setting `language` picks one.
import type { Limit, WindowKind } from "./limits";

export const LANGUAGES = ["en", "ru"] as const;
export type Language = (typeof LANGUAGES)[number];
export const languageOf = (value: unknown): Language => (value === "ru" ? "ru" : "en");

const en = {
  locale: "en-GB",
  names: { "five-hour": "The 5-hour Codex limit", weekly: "The weekly Codex limit", other: "The Codex limit" } as Record<WindowKind, string>,
  at: (time: string) => `at ${time}`,
  tomorrow: "tomorrow",
  on: (day: string) => `on ${day}`,
  usedUp: (name: string) => `${name} is used up`,
  wasUsedUp: (name: string) => `${name} was used up`,
  opened: (when: string) => `It opened ${when}.`,
  opens: (when: string, then: string) => `It opens ${when}${then}. This is a time limit: you are not charged.`,
  next: { waiting: ", and the thread goes on by itself", manual: ". Then continue the thread yourself", none: "" },
  said: (words: string) => `Codex said: ${words}`,
};

const ru: typeof en = {
  locale: "ru-RU",
  names: { "five-hour": "5-часовой лимит Codex", weekly: "Недельный лимит Codex", other: "Лимит Codex" },
  at: (time) => `в ${time}`,
  tomorrow: "завтра",
  on: (day) => day,
  usedUp: (name) => `${name} исчерпан`,
  wasUsedUp: (name) => `${name} был исчерпан`,
  opened: (when) => `Открылся ${when}.`,
  opens: (when, then) => `Откроется ${when}${then}. Это лимит по времени, деньги не списываются.`,
  next: { waiting: ", тред продолжится сам", manual: ". Потом продолжи тред вручную", none: "" },
  said: (words) => `Ответ Codex: ${words}`,
};

const wordsOf = (language: Language) => (language === "ru" ? ru : en);

/** "at 15:37", "tomorrow at 09:10", "on 6 January at 10:37", in the time zone of the reader. */
export function when(at: number, now: number, language: Language = "en"): string {
  const t = wordsOf(language);
  const date = new Date(at);
  const time = t.at(date.toLocaleTimeString(t.locale, { hour: "2-digit", minute: "2-digit" }));
  const day = (shift: number) => {
    const other = new Date(now);
    other.setDate(other.getDate() + shift);
    return other.toDateString() === date.toDateString();
  };
  if (day(0)) return time;
  if (day(1)) return `${t.tomorrow} ${time}`;
  return `${t.on(date.toLocaleDateString(t.locale, { day: "numeric", month: "long" }))} ${time}`;
}

export function textOf({ window, resetsAt, next }: Pick<Limit, "window" | "resetsAt" | "next">, now: number, language: Language = "en") {
  const t = wordsOf(language);
  const at = when(resetsAt, now, language);
  if (resetsAt <= now) return { title: t.wasUsedUp(t.names[window]), body: t.opened(at) };
  return { title: t.usedUp(t.names[window]), body: t.opens(at, t.next[next]) };
}

export const saidBy = (words: string, language: Language) => wordsOf(language).said(words);
