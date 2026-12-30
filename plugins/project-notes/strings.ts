// Every word the user reads, in English and Russian. The setting `language` picks one.
const en = {
  note: "Note",
  noteOf: (project: string) => `Note: ${project}`,
  textOf: (project: string) => `Text of the note: ${project}`,
  placeholder: "A short note about the project",
  done: "Done",
  saving: "Saving…",
  failed: "Could not save",
  retry: "Retry",
  notLoaded: (reason: string) => `Project notes did not load: ${reason}`,
  notSaved: (reason: string) => `The note was not saved: ${reason}. Your text is still in the note window.`,
};

const ru: typeof en = {
  note: "Заметка",
  noteOf: (project) => `Заметка: ${project}`,
  textOf: (project) => `Текст заметки: ${project}`,
  placeholder: "Короткая заметка по проекту",
  done: "Готово",
  saving: "Сохраняем…",
  failed: "Не удалось сохранить",
  retry: "Повторить",
  notLoaded: (reason) => `Заметки проектов не загрузились: ${reason}`,
  notSaved: (reason) => `Заметка не сохранена: ${reason}. Текст остался в окне заметки.`,
};

export const LANGUAGES = ["en", "ru"] as const;
export type Strings = typeof en;
export const stringsFor = (language: unknown): Strings => (language === "ru" ? ru : en);
