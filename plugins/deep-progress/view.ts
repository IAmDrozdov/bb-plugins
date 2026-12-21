import type { Entry } from "./schema";

export type Open = (id: string, messageSeq?: number) => void;

export const labels = {
  working: ["Работает", "Play"],
  waiting: ["Ждёт ответа", "MessageSquare"],
  queued: ["Ожидает", "Clock"],
  failed: ["Ошибка", "X"],
  stopped: ["Остановлен", "Square"],
  finished: ["Ход завершён", "CircleCheck"],
  idle: ["Без активности", "Circle"],
  unknown: ["Нет данных", "Minus"],
} as const;
export const progressIcon = { completed: "CircleCheck", failed: "X", active: "ArrowRight", pending: "Circle" };
export const stepNames = {
  pending: "Запланировано",
  completed: "Отмечено выполненным",
  active: "Текущий шаг плана",
  failed: "Отмечена ошибка",
};

const time = (at: number) => new Date(at).toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });
export function when(at: number) {
  const date = new Date(at);
  return (
    (date.toDateString() === new Date().toDateString()
      ? ""
      : date.toLocaleDateString("ru", { day: "numeric", month: "short" }) + " ") + time(at)
  );
}
export function span(ms: number) {
  const min = Math.max(0, Math.floor(ms / 60_000));
  return min < 1 ? "< 1 мин" : min < 60 ? min + " мин" : Math.floor(min / 60) + " ч " + (min % 60) + " мин";
}

/** The short line of a card and where it comes from: bb's status, the plan, the agent or a tool. */
export function brief(row: Entry, grouped: boolean): { source: string; text: string } {
  const agent = row.message ? { source: "Агент", text: row.message } : { source: "Инструмент", text: row.action };
  if (row.stale && row.state === "unknown") return { source: "", text: "Не удалось прочитать события" };
  if (row.deferred) return { source: "", text: "События прочитаются при открытии списка" };
  if (row.state === "unknown") return { source: "", text: "Загрузка событий…" };
  if (grouped && row.state === "failed") return agent;
  if (row.state === "waiting" && row.questions.length)
    return { source: "Вопросы · " + row.questions.length, text: row.questions[0] };
  if (row.state === "working") {
    if (row.reason === "Работа в фоне") return { source: "В фоне", text: row.background[0] || row.reason };
    if (row.reason === "Останавливается") return { source: "", text: row.reason };
    const current = !row.planOld && row.plan.find((s) => s.status === "active");
    if (current) return { source: "Шаг плана", text: current.text };
    if (row.reason === "Выполняется") return { source: "Инструмент", text: row.action };
    if (row.background.length) return { source: "В фоне", text: row.background[0] };
  }
  if (row.reason) return { source: "", text: row.reason };
  return agent;
}
