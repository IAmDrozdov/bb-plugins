// UI text in Russian and English; the block's `locale` wins, else the browser language.
import type { ReplyStrings } from "./questions";

export type Locale = "ru" | "en";

export interface Strings {
  writing: string;
  invalid: string;
  recommended: string;
  optional: string;
  other: string;
  otherPlaceholder: string;
  answerPlaceholder: string;
  addNote: string;
  notePlaceholder: string;
  general: string;
  send: string;
  sending: string;
  sent: string;
  edit: string;
  missing: string;
  noComposer: string;
  count: (n: number) => string;
  reply: ReplyStrings;
  reportLoading: string;
  reportNoFile: string;
  reportExpand: string;
  reportCollapse: string;
  reportReload: string;
  reportOpen: string;
  reportActions: string;
  reportWidth: string;
  reportAllowed: string;
  reportErrors: Record<"bad-path" | "not-html" | "not-found" | "not-allowed" | "too-large", string>;
}

function ruQuestions(n: number): string {
  const tens = n % 100;
  const ones = n % 10;
  if (tens >= 11 && tens <= 14) return `${n} вопросов`;
  if (ones === 1) return `${n} вопрос`;
  if (ones >= 2 && ones <= 4) return `${n} вопроса`;
  return `${n} вопросов`;
}

const ru: Strings = {
  writing: "Готовлю вопросы…",
  invalid: "Блок вопросов не разобран",
  recommended: "рекомендация",
  optional: "по желанию",
  other: "Свой вариант",
  otherPlaceholder: "Ваш вариант",
  answerPlaceholder: "Ваш ответ",
  addNote: "Комментарий",
  notePlaceholder: "Комментарий к этому ответу",
  general: "Общий комментарий",
  send: "Ответить",
  sending: "Отправляю…",
  sent: "Ответ отправлен",
  edit: "Изменить ответы",
  missing: "Нет ответа на:",
  noComposer: "Поле ввода этого треда не на экране. Ответ скопирован в буфер обмена.",
  count: ruQuestions,
  reply: { heading: "Ответы", other: "свой вариант", note: "Комментарий", general: "Общий комментарий", skipped: "(без ответа)" },
  reportLoading: "Загружаю отчёт…",
  reportNoFile: "В директиве нет атрибута file.",
  reportExpand: "Развернуть",
  reportCollapse: "Свернуть",
  reportReload: "Обновить",
  reportOpen: "Открыть в браузере",
  reportActions: "Действия с отчётом",
  reportWidth: "Потяните, чтобы изменить ширину. Двойной щелчок вернёт обычную.",
  reportAllowed: "Разрешённые папки (настройка плагина Reply Forms):",
  reportErrors: {
    "bad-path": "Путь к отчёту должен быть абсолютным или начинаться с ~/.",
    "not-html": "Показываются только файлы .html и .htm.",
    "not-found": "Файл отчёта не найден.",
    "not-allowed": "Файл лежит вне папок, которые плагину разрешено показывать.",
    "too-large": "Отчёт больше 5 МБ.",
  },
};

const en: Strings = {
  writing: "Writing questions…",
  invalid: "The questions block could not be read",
  recommended: "recommended",
  optional: "optional",
  other: "Other",
  otherPlaceholder: "Your option",
  answerPlaceholder: "Your answer",
  addNote: "Comment",
  notePlaceholder: "Comment on this answer",
  general: "General comment",
  send: "Reply",
  sending: "Sending…",
  sent: "Reply sent",
  edit: "Edit answers",
  missing: "No answer for:",
  noComposer: "This thread's composer is not on screen. The reply was copied to the clipboard.",
  count: (n) => (n === 1 ? "1 question" : `${n} questions`),
  reply: { heading: "Answers", other: "other", note: "Comment", general: "General comment", skipped: "(no answer)" },
  reportLoading: "Loading report…",
  reportNoFile: "The directive has no file attribute.",
  reportExpand: "Expand",
  reportCollapse: "Collapse",
  reportReload: "Reload",
  reportOpen: "Open in browser",
  reportActions: "Report actions",
  reportWidth: "Drag to change the width. Double-click for the usual width.",
  reportAllowed: "Allowed folders (Reply Forms plugin setting):",
  reportErrors: {
    "bad-path": "The report path must be absolute or start with ~/.",
    "not-html": "Only .html and .htm files are shown.",
    "not-found": "The report file was not found.",
    "not-allowed": "The file is outside the folders this plugin may show.",
    "too-large": "The report is larger than 5 MB.",
  },
};

export function strings(explicit?: Locale): Strings {
  if (explicit !== undefined) return explicit === "ru" ? ru : en;
  const browser = typeof navigator === "undefined" ? "en" : navigator.language.toLowerCase();
  return browser.startsWith("ru") ? ru : en;
}
