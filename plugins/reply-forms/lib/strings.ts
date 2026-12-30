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
  fileFailed: string;
  castTitle: string;
  castSearching: string;
  castNothing: string;
  castAgain: string;
  castConnecting: string;
  castConverting: string;
  castPlay: string;
  castPause: string;
  castStop: string;
  castHide: string;
  castPosition: string;
  castOn: (device: string) => string;
  castErrors: Record<"no-file" | "no-device" | "unreachable" | "unplayable" | "blocked" | "lost", string>;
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
    "too-large": "Отчёт больше 5 МБ, в чате он не показывается.",
  },
  fileFailed: "Не удалось открыть файл в этом треде.",
  castTitle: "На телевизор",
  castSearching: "Ищу устройства…",
  castNothing: "Ничего не нашлось. Телевизор и компьютер с bb должны быть в одной сети.",
  castAgain: "Искать снова",
  castConnecting: "Подключаюсь…",
  castConverting: "Телевизор не понял формат, перекодирую…",
  castPlay: "Продолжить",
  castPause: "Пауза",
  castStop: "Остановить показ",
  castHide: "Скрыть",
  castPosition: "Место в видео",
  castOn: (device) => `Видео на экране «${device}»`,
  castErrors: {
    "no-file": "Файла видео нет рядом со страницей.",
    "no-device": "Устройство пропало из сети.",
    unreachable: "Устройство не отвечает.",
    unplayable: "Устройство не смогло показать это видео.",
    blocked: "Устройство не открыло файл. Возможно, мешает файрвол компьютера с bb.",
    lost: "Связь с устройством прервалась.",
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
    "too-large": "The report is larger than 5 MB, too large for the chat.",
  },
  fileFailed: "Could not open the file in this thread.",
  castTitle: "Play on TV",
  castSearching: "Looking for devices…",
  castNothing: "Nothing found. The TV and the computer with bb must be in the same network.",
  castAgain: "Look again",
  castConnecting: "Connecting…",
  castConverting: "The TV cannot read this format, converting…",
  castPlay: "Play",
  castPause: "Pause",
  castStop: "Stop",
  castHide: "Hide",
  castPosition: "Position in the video",
  castOn: (device) => `Video on “${device}”`,
  castErrors: {
    "no-file": "The video is not beside the page.",
    "no-device": "The device is no longer in the network.",
    unreachable: "The device does not answer.",
    unplayable: "The device could not play this video.",
    blocked: "The device did not open the file. The firewall of the computer with bb may be in the way.",
    lost: "The connection to the device was lost.",
  },
};

export function strings(explicit?: Locale): Strings {
  if (explicit !== undefined) return explicit === "ru" ? ru : en;
  const browser = typeof navigator === "undefined" ? "en" : navigator.language.toLowerCase();
  return browser.startsWith("ru") ? ru : en;
}
