// The words: labels for the engine's codes, Russian plurals, dates and durations.

export function plural(n: number, one: string, few: string, many: string): string {
  const tens = n % 100;
  const ones = n % 10;
  const word = tens >= 11 && tens <= 14 ? many : ones === 1 ? one : ones >= 2 && ones <= 4 ? few : many;
  return `${n.toLocaleString("ru-RU")} ${word}`;
}
export const findingsCount = (n: number) => plural(n, "находка", "находки", "находок");

const clock = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" });
const dayOfYear = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", year: "numeric" });

const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
/** A day's name: «сегодня», «вчера», «завтра» or the date. */
function dayName(at: number, now: number): string {
  const days = Math.round((midnight(at) - midnight(now)) / 86_400_000);
  if (days === 0) return "сегодня";
  if (days === -1) return "вчера";
  if (days === 1) return "завтра";
  return (new Date(at).getFullYear() === new Date(now).getFullYear() ? day : dayOfYear).format(at);
}

/** «сегодня в 12:00» */
export const when = (at: number, now: number) => `${dayName(at, now)} в ${clock.format(at)}`;
export const parse = (time: string | null): number | null => (time === null ? null : Date.parse(time));

export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "только что";
  if (minutes < 60) return `${minutes} мин назад`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} ч назад` : `${plural(Math.floor(hours / 24), "день", "дня", "дней")} назад`;
}

export function duration(ms: number): string {
  if (ms < 1000) return "меньше 1 с";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} с`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 === 0 ? `${minutes} мин` : `${minutes} мин ${seconds % 60} с`;
  return `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
}

/** An engine's phrase as a sentence of its own. */
export function sentence(phrase: string): string {
  const said = phrase.trim();
  if (said === "") return "";
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}${/[.!?…]$/.test(said) ? "" : "."}`;
}

/** A table entry for a code from a record; `constructor` is no entry. */
export const own = <T,>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);
/** A code's label, or the code itself when the engine learned a new one. */
export const label = (labels: Record<string, string>, value: string) => own(labels, value) ?? value;

export const SEVERITIES: Record<string, string> = { critical: "Критическая", high: "Высокая", medium: "Средняя", low: "Низкая", unknown: "Без оценки" };
export const DECISIONS: Record<string, string> = {
  silent: "Только запись",
  weekly: "В сводку за неделю",
  message: "Сообщение тебе",
  fix: "Исправление",
  stop: "Сервис остановлен",
};
export const STATUSES: Record<string, string> = {
  pending: "ждёт очереди",
  running: "идёт",
  waiting: "ждёт тебя",
  ok: "готово",
  failed: "не удалось",
  skipped: "пропущено",
  blocked: "не пройдено",
};
export const FIX_STATUSES: Record<string, string> = {
  preparing: "Готовится",
  "awaiting-approval": "Ждёт тебя",
  running: "Выкатывается",
  done: "Выкачено",
  failed: "Не удалось",
  "rolled-back": "Откатили",
  rejected: "Отклонено",
  blocked: "Не прошло условия",
  expired: "Устарело",
  damaged: "Не читается",
};
export const MODES = {
  off: { title: "Только сообщать", text: "Движок находит и сообщает. На сервере ничего не меняется." },
  ask: { title: "Спрашивать", text: "Исправление готовится само и ждёт твоего «Выкатить»." },
  auto: { title: "Выкатывать сразу", text: "Исправление, которое прошло все условия, уходит на сервер без вопроса." },
} as const;
export const CHECK_NAMES = {
  server: { title: "Сервер", text: "контейнеры и система на живом сервере" },
  packages: { title: "Пакеты", text: "версии из lock-файлов" },
  code: { title: "Код", text: "секреты в git и опасные места" },
  infra: { title: "Инфраструктура", text: "Dockerfile, compose, Terraform, CI" },
} as const;
