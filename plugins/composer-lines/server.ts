// Composer Lines: the settings the frontend reads, and the reviews its panel starts.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { parseReviewers } from "./reviewers";
import { reviews } from "./reviews";

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    oneLine: {
      type: "boolean",
      label: "Весь блок ввода в одну строку",
      description:
        "В чате плюс, микрофон и отправка встают в строку с текстом, ряд под полем уходит. Модель, доступ и контекст открываются кнопкой «AI» в той же строке. Проект, папка и ветка видны в боковой панели, на вкладке сведений.",
      default: false,
    },
    reviewers: {
      type: "string",
      label: "Ревью другими моделями (JSON)",
      description:
        "Модели, которые можно позвать на ревью чата из панели «AI». Каждая проверяет работу в своём сабтреде. Формат описан в README плагина. Пусто: раздела в панели нет.",
      experimental_multiline: true,
      default: "",
    },
  });
  reviews(bb, async () => parseReviewers((await settings.get()).reviewers));
}
