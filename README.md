# Plugins for bb

Plugins for [bb](https://getbb.app). Everything in the pictures is made up.

These are in English, with Russian as a setting where they have words of their own:

| Plugin | What it does |
|---|---|
| [Background Tasks](plugins/background-tasks) | A row in the sidebar for each command and agent running in the background, with live output and a Stop button |
| [Deep Progress](plugins/deep-progress) | The plan step of a thread and its children, what was tested since the last edit, and an estimate of the time left |
| [New Subthread](plugins/new-subthread) | Start a child thread from any thread's menu |
| [Project Notes](plugins/project-notes) | A short note on each project |
| [Small Input](plugins/small-input) | A message field as tall as its text, or the whole composer in one line |
| [MCP Sign-in](plugins/mcp-sign-in) | A sign-in button beside bb's warning about an MCP server of Claude Code |
| [Codex Limits](plugins/codex-limits) | Says when a used-up Codex limit opens, and the thread goes on by itself |
| [Force Click](plugins/force-click) | A thread's menu opens when you press the trackpad harder. Mac only |

To install them from this repository (bb 0.52+, git and npm):

```sh
git clone https://github.com/IAmDrozdov/bb-plugins.git ~/.bb/bb-plugins
~/.bb/bb-plugins/scripts/install.sh background-tasks new-subthread   # the ones you want
```

A bb plugin runs with full access to your machine, so read the code first. The rest are listed below in Russian: `today`,
`start-presets`, `running-now` and `security-watch` have a Russian interface only.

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
| [new-subthread](plugins/new-subthread) | Кнопка на строке треда: создать дочерний тред, не открывая родительский |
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
<img src="plugins/new-subthread/screenshots/row.png" width="640" alt="Кнопка на строке треда">

![Окно нового дочернего треда](plugins/new-subthread/screenshots/dialog.png)

### mcp-sign-in
![Кнопка Sign in](plugins/mcp-sign-in/screenshots/button.png)

### codex-limits
![Записка о лимите в чате](plugins/codex-limits/screenshots/note.png)

### small-input
![Весь блок под чатом в одну строку и открытая кнопка «AI»](plugins/small-input/screenshots/one-line.png)
<img src="plugins/small-input/screenshots/lines.png" width="800" alt="Поле растёт вместе с текстом">

### force-click
<img src="plugins/force-click/screenshots/menu.png" width="760" alt="Меню треда">

### running-now
<img src="plugins/running-now/screenshots/card.png" width="320" alt="Список работающих тредов">

## Лицензия

[MIT](LICENSE)
