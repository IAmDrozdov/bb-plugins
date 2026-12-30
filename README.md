# Плагины для bb

Плагины для [bb](https://getbb.app). Все данные на скриншотах вымышленные.

## Поставить

Напиши агенту в bb:

> Возьми репозиторий https://github.com/IAmDrozdov/bb-plugins и поставь все плагины.

Или сам:

```sh
git clone https://github.com/IAmDrozdov/bb-plugins.git ~/.bb/bb-plugins
~/.bb/bb-plugins/scripts/install.sh            # все
~/.bb/bb-plugins/scripts/install.sh today      # один
```

Нужны bb 0.52+, git и npm. Плагины bb работают с полными правами на твоей машине, поэтому сначала посмотри код.
Переезжает только код: задачи, заметки и настройки каждый bb хранит у себя.

## Плагины

| Плагин | Что делает |
|---|---|
| [today](plugins/today) | Страница дня: задачи, стендап, открытые PR, токены и лимиты, нагрузка с кнопкой «Оптимизировать», диск |
| [start-presets](plugins/start-presets) | Кнопки быстрого старта, состояние тредов точками, значки веток и PR в сайдбаре, переключатель уведомлений, число ждущих чатов на значке в Dock |
| [background-tasks](plugins/background-tasks) | Фоновые команды и агенты под тредом, их вывод и схема в боковой панели |
| [deep-progress](plugins/deep-progress) | Ход работы треда и его веток, сверка запроса с планом, проверками и правками, оценка срока |
| [thread-usage](plugins/thread-usage) | Вызовы модели, инструменты и токены треда на одной шкале времени |
| [security-watch](plugins/security-watch) | Прогоны проверки безопасности прямо в автоматизациях bb: что проверено, что найдено, исправление и твоё решение. Нужен свой движок проверки |
| [reply-forms](plugins/reply-forms) | Вопросы агента формой в ответе и HTML-отчёт прямо в чате: слайды во всю высоту, ширина меняется за край. Видео из отчётов и превью можно отправить на телевизор, имена файлов в ответе открываются в соседней колонке |
| [inline-vis-wide](plugins/inline-vis-wide) | HTML-превью на всё окно bb или шире за край, озвучка и сохранение отчётов |
| [project-notes](plugins/project-notes) | Короткая заметка у каждого проекта |
| [running-now](plugins/running-now) | Список тредов, которые работают сейчас: сколько идут и какую долю процессора берут. Пауза одного или всех. Режим игры: освободить компьютер и вернуть всё обратно |
| [agent-browsers](plugins/agent-browsers) | Два Chrome только для агентов: входишь на сайты один раз, а пароль или капчу проходишь с телефона прямо в bb |
| [codex-limits](plugins/codex-limits) | Когда лимит Codex исчерпан, чат говорит, во сколько он откроется, и тред сам продолжается после сброса |
| [small-input](plugins/small-input) | Маленькое поле ввода: одна строка, растёт вместе с текстом и сворачивается, когда уходишь из поля. По желанию в одну строку весь блок под чатом: модель, доступ, лимит и ревью другими моделями открываются кнопкой «AI» |
| [force-click](plugins/force-click) | Сильное нажатие на тред в сайдбаре открывает его меню. Для Mac с трекпадом Force Touch |
| [new-subthread](plugins/new-subthread) | Плюс на строке треда: создать дочерний тред |
| [mcp-sign-in](plugins/mcp-sign-in) | Кнопка входа рядом с предупреждением MCP-сервера |

### today
![Страница дня](plugins/today/screenshots/dashboard.png)

### start-presets
![Стартовый экран и сайдбар](plugins/start-presets/screenshots/home.png)
<img src="plugins/start-presets/screenshots/legend.png" width="320" alt="Легенда точек и значков">

### background-tasks
![Фоновая команда во вкладке](plugins/background-tasks/screenshots/task.png)

### deep-progress
![Ход работы по веткам](plugins/deep-progress/screenshots/tree.png)

### thread-usage
![Шкала вызовов и токенов](plugins/thread-usage/screenshots/timeline.png)

### security-watch
![Прогон с найденной дырой и готовым исправлением](plugins/security-watch/screenshots/run.png)
![Что проверять и что делать с находками](plugins/security-watch/screenshots/settings.png)

### reply-forms
![Форма с вопросами](plugins/reply-forms/screenshots/questions.png)

### inline-vis-wide
![Превью в ответе и то же превью на всё окно bb](plugins/inline-vis-wide/screenshots/expand.png)

### project-notes
<img src="plugins/project-notes/screenshots/note.png" width="640" alt="Заметка проекта">

### new-subthread
<img src="plugins/new-subthread/screenshots/row.png" width="320" alt="Плюс на строке треда">

![Окно нового дочернего треда](plugins/new-subthread/screenshots/dialog.png)

### mcp-sign-in
![Кнопка Sign in](plugins/mcp-sign-in/screenshots/button.png)
