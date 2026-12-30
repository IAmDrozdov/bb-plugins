# Background Tasks

Shows what a bb thread runs in the background: its commands and its Claude Code agents.

The interface is in English, or in Russian with `bb plugin config background-tasks set language ru`.

## What you see

- **Rows in the thread list.** Under a thread, at the level of its child threads, one row per running task: a terminal
  icon for a command, a robot for an agent, the description and the time since the start. A thread without background
  work looks as it does without the plugin. When a task ends, its row fades out. The rows fold with their thread; a
  thread without child threads gets the same arrow after its name, and it folds the task rows.
- **The task's tab** in the thread's side panel opens with a click on the row (Cmd or Ctrl opens the thread in a split).
  A command has its diagram, status and exit code. An agent has its prompt and its steps: texts, tool calls with their
  outcome, the final report. **Stop** is there for a task bb can stop, and asks first. After the end the tab keeps the
  output and says how the task ended.
- **The command diagram.** On the left the files the command runs and reads, in the middle its steps, on the right the
  files it writes and “Task output”, which is what it prints without a redirect. Below it two texts are open: the script and
  the log it fills. A click on a file opens its text, a click on a step shows its place in the command, the link in the
  header opens the file in bb, the button beside it copies the path. A growing file says “writing”, and its arrow moves
  when only one step can be filling it. In a tab under 760 px the diagram folds under “Command diagram”, “Output” is
  open first, and the segment beside it shows the script, the input file or the command.
- **Links in bb's card above the message field.** In “Running background command/agent: …” the task's name links to the
  same tab. A card folded to “Running N background …” gets its links once you unfold it.
- **Without that card**, with the `hideCard` setting: the rows and the tab already say the same. A card of scripts alone stays.
- **A badge on the thread row** with the number of tasks, as a fallback. It shows only with Organize → Rows → Metadata
  on in bb; the plugin does not change that setting.

Workflows (`local_workflow`) and scripts (`local_script`) are not shown: a script has no output file, and bb's card
lists it. Agents in the foreground are shown, because bb counts them as background work.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `language` | `en` | `en` or `ru`. The settings page itself is in English |
| `hideCard` | off | Hides bb's “Running background …” card above the message field |

The plugin has no database and no kv. The browser's `localStorage` holds the threads whose task rows are folded
(`bb.background-tasks.folded`).

## Where the data comes from

- Running tasks: `sdk.threads.experimental_backgroundTasks.list`, for up to 40 threads a call. Read again when the
  sidebar's `activity.backgroundCommands/backgroundAgents` counts change, every 30 seconds, and when the browser tab
  becomes visible.
- The command, the path of its output and the result: the thread's events (`item/started` with `type: "backgroundTask"`,
  the parent `commandExecution` or `delegation`, `item/backgroundTask/progress`, `item/backgroundTask/completed`).
- The diagram is built on the server: `shell.ts` parses the command, `flow.ts` finds steps and files. It knows `cd`, the
  command's own variables, `$HOME`, `$TMPDIR`, `$BB_THREAD_STORAGE`, groups, functions and loops over a list. The working
  folder comes from bb's line “Session cwd remains …”, otherwise it is the folder of the thread's environment. A name only
  the run knows (`run-$i.log`) is shown as written, without a text. A file the parser is not sure of shows only if it
  exists. A command it cannot parse is one step.
- Files of the diagram are read by the host entry (`flow-files.ts`). Paths come only from the command bb recorded; the
  page sends a file's number. Only regular text files are read, up to 256 KB: a log from its end, a source from its start.
- Output and agent logs are read by the host entry on the thread's machine, while the tab is open and visible. It reads
  only the path bb's events name or, for a running agent, `~/.claude/projects/*/<session>/subagents/agent-<id>.jsonl`.
  Symlinks are resolved, and the result must be in Claude Code's task folder (`<tmp>/claude-<uid>`) or in
  `~/.claude/projects`. One read takes up to 256 KB of a command's output and 4 MB of an agent's log.

### Secrets stay unread

`.env`, keys, cookies, `*.tfvars` and the like (`isSecret` in `flow-files.ts`) show their name, never their text.
A script counts as a secret when its name ends in such a word (`secrets.sh`, `aws-credentials.prod.py`) and does not say what is done with it (`check-secrets.sh`, `count-tokens.py`); `token-usage.ts` is shown.
The rule reads names, not contents: a key inside `deploy.sh` is shown with the rest of that script.

## What it relies on in bb's markup

bb has no API for rows in the thread list or for the card above the message field, so an update of bb can break these.
The selectors are those of bb 0.52:

- the list: `[data-bb-plugin="thread-list"]`, a thread's row `[data-sidebar-rename-row]` with
  `a[data-sidebar-thread-id]`, its inline `padding-left`, the arrow `button[aria-expanded]:not([aria-haspopup])`, the
  windows `[data-sidebar-windowed-item]`; for the plugin's own arrow also `.bb-thread-title` and the classes
  `bb-sidebar-hover-actions*`;
- the card: `section[aria-label^="Background "]` inside `[data-promptbox-shell]`, the `title` of a task's name, and
  `[data-thread-window]` to find the thread's pane;
- events: the text “Output is being written to: <path>” in the output of `commandExecution`, the fields `familyId` and
  `outputFile`;
- Claude Code's paths: `<tmp>/claude-<uid>/<project>/<session>/tasks/<id>.output` and `subagents/agent-<id>.jsonl`.

When the markup is not found there are no rows and no links, without an error; the badge still works.

## Known limits

- With `hideCard` a script is not visible while a command or an agent runs beside it: bb puts them in one “Background
  activity” card, and a folded card does not say what is in it.
- bb estimates the height of rows it has not measured from the last one it did, and task rows are inside a bb row. The
  scroll bar can jump a little until the next plain row corrects the estimate.
- The diagram shows files as they are now. A script edited since the start says “changed after the start”; its earlier text
  is not kept.
- The diagram does not know which step runs now, and does not look inside scripts: a file that a script writes by itself is
  not on it.
- It does not know which branch of `||` or `if` ran: after `cd a || cd b` files have no text (“path unknown”).
- A very large command (many nested loops, over 200,000 characters) is one step: the server has one thread, and a long
  parse would stop the rows too.
- “Older than this run” and “changed after the start” compare bb's clock with the machine's. With more than 2 seconds
  between them the notes can be wrong.
- The start of a task is searched for in the last 4,000 `item/started` events of its thread. A very old task in a very long
  thread may have none: its row has no time, its tab no command and no output. The search repeats after 5 seconds, 1, 5 and
  15 minutes.

## Development

```sh
npm install --cache "$TMPDIR/npm-cache"
npm test              # vitest
npm run typecheck     # tsc --noEmit
bb plugin build .
bb plugin install "path:$PWD"     # the first time
bb plugin reload background-tasks # after a build
```

Every text of the interface is in `strings.ts`, in both languages.
