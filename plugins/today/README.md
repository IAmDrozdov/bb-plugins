# Today

A page in bb's navigation, titled «Dashboard», with six blocks for the working day. «Задачи на день», «Стендап» and a second report, when one is set up, are tabs of one card. That card, «Мои PR», «Токены и лимиты» and «Система» each fold by the chevron in their header. The fold, the chosen tabs, the provider and the measure of the token chart are kept in the page's localStorage. The plugin id stays `today`.

| Block | What it shows | Where it comes from |
|---|---|---|
| Задачи на день | The todos of a day. An open todo carries over to the next day with the day it was added; a finished one stays on the day it was finished. The arrows in the block's header step back a day at a time; a past day is writable like today. | The plugin's own database, see "How todos are stored". |
| Стендап | Empty until «Собрать стендап» is clicked. The click runs the standup command in a hidden agent thread and the window fills with the thread's last reply. The next day it is empty again. | A thread spawned in the chosen project; the run is kept under the key `standup`. |
| Second report | A tab named by `secondReportTitle`; it runs `secondReportCommand` and has the same controls and daily reset as «Стендап». Without both settings there is no tab. | A separate thread in the same project, stored under `secondReport`. |
| Мои PR | Open pull requests of the account `gh` is signed in as: draft, conflicts, CI and review state, last update. | `gh api graphql` on this machine, re-read at most every two minutes or on «Обновить». |
| Токены и лимиты | Tokens and the share of the weekly limit spent per day over 14 days, each day split by project; a click on a day opens its threads as bars. «Календарь» shows a year of days as squares, see "The calendar". «Все» adds every provider up; then a tab per provider: Claude Code, Codex and, when `secondClaudeDir` is set, a second Claude Code account. | Claude Code and Codex logs on the primary host, read only on the block's «Обновить». See "How token usage is counted". |
| Система | Three tabs. «Нагрузка»: processes by CPU and RAM with a CPU line over the last 10 minutes each; «Пик CPU» and a drag along the lines show any moment of that window; «Оптимизировать» lets go of what a game does not need, see "Playing while agents work". «Память»: what memory holds (apps, system, compressed, file cache, free, pressure) and a map of processes by RAM; a tile with children opens into them. «Диск»: who takes the disk, below. Processes are grouped by launch tree, see "How «Система» samples". | `ps`, `vm_stat`, `sysctl` and `top` on the primary host, read every 5 s while a tab is open. |
| Диск (tab of «Система») | Who takes the disk: worktrees, Docker, package caches and the agents' session data, each split into «безопасно», «спросить», «не трогаем» and «защищено», with the reason for every item. «Почистить…» lists what may go before anything is deleted. | A read-only scan on the primary host, run only on «Обновить». See "What the disk cleanup may delete". |

The navigation icon carries a badge with the number of open todos. Select «Новая задача» to type in place.
The row menu offers «Удалить». The row keeps «Отменить» for six seconds before sending the removal.
Leaving the list during this interval cancels the pending removal.

The «Репозитории» dropdown in the PR block lists every repository with an open PR; the eye beside
a repository shows or hides its PRs. Hidden repositories are kept in the plugin's storage (key
`prs.hiddenRepos`) and stay in the dropdown while hidden, so they can be shown again. The filter is
applied on the page: the search still reads every repository, so the count of hidden PRs is known.

## Settings

Settings → Installed plugins → Today, or `bb plugin config today set <key> <value>`.

| Key | Default | Meaning |
|---|---|---|
| `standupProject` | none | Project folder for both report commands. Choose a project where the commands exist. |
| `standupCommand` | `/standup` | Command for «Стендап». |
| `secondReportTitle`, `secondReportCommand` | none | Tab name and command of a second report. |
| `standupModel` | `claude-sonnet-5-5` | Claude Code model for both reports. |
| `standupReasoningLevel` | `medium` | Reasoning level for both reports. |
| `standupPermissionMode` | `auto` | Permission mode for both reports: `auto`, `accept-edits` or `full`. |
| `prQuery` | `is:pr is:open author:@me archived:false sort:updated-desc` | The GitHub search behind the PR list. Add `org:<name>` to narrow it. |
| `fixProjects` | `[]` | Which bb project repairs which repository, as JSON. |
| `fixModel` | `claude-opus-5-5` | Model of a repair thread. |
| `fixReasoningLevel` | `medium` | Reasoning level of a repair thread. |
| `fixPermissionMode` | `auto` | Permission mode of a repair thread: `auto`, `accept-edits` or `full`. The thread reads CI logs and comments that others can write, so think twice about `full`. |
| `diskRoots` | `~/work, ~/projects` | Folders the disk scan searches for git repositories with linked worktrees, three levels deep, comma or newline separated. |
| `diskRunsFolder` | `agent_runs` | Name of the folder where an agent harness keeps its runs, see "Harness runs". |
| `diskStandPrefixes` | `task` | Prefixes of the containers of a run's stand, comma separated, see "Harness runs". |
| `diskArchive` | none | Folder for copies of Claude Code transcripts, made before each scan. Empty: no copies. |
| `secondClaudeDir` | none | `CLAUDE_CONFIG_DIR` of a second Claude Code account, absolute or from `~/`. Its usage gets its own tab, see "A second Claude Code account", and `diskArchive` keeps its transcripts too. Empty: no tab. |
| `secondClaudeTitle` | `Claude Code 2` | Title of that tab. |
| `systemHistory` | off | Keep sampling processes while «Система» is closed, so «Нагрузка» opens with the last 10 minutes. Off: sampling runs only while the card is watched and stops 20 s after. |
| `secondClaudeProvider` | none | Id of the bb provider that runs under that account (`bb provider list`): its threads and its weekly limit go to the tab. Empty: neither. |

## How todos are stored

Todos are the one thing here that cannot be recreated, so they are not in kv. They live in the
plugin's own SQLite database (`bb.storage.database()`, the file `~/.bb/plugins/today/data.db`).

| Stored | Where | `bb plugin reload`, install from another path, bb update | `bb plugin remove` |
|---|---|---|---|
| Todos | `data.db`, table `todos` | kept | kept |
| Token usage by file and hour, its read/write split and messages, session names, limit readings | `data.db`, tables `usage_files`, `usage_hours`, `usage_detail`, `usage_sessions`, `usage_limits` | kept | kept |
| Hidden repositories, the day's reports | kv (`prs.hiddenRepos`, `standup`, `secondReport`) | kept | deleted |
| Token scan state | kv (`usage.scannedSince`, `usage.scanVersion`, `usage.threadsMappedAt`, `usage.refreshedAt`, `usage.secondDir`, `usage.secondProvider`) | kept | deleted |
| Disk size history, one row per area per scan; the cleanup log, one row per item with its outcome and reason | `data.db`, tables `disk_scans`, `disk_cleanup_log` | kept | kept |
| The last disk scan, the last cleanup, the last archive run | kv (`disk.scan`, `disk.lastClean`, `disk.archive`) | kept | deleted |
| The last 10 minutes of process samples | The server's memory only | lost | lost |
| Settings | bb's plugin settings | kept | deleted |

The hidden repositories are a preference and each report is rebuilt by one click, so kv is enough
for them. kv also caps a value at 256 KB, which a list that is never pruned would reach.

Rules the code keeps, and a change to this plugin must keep:

- **The shape changes only by appending** a statement to `MIGRATIONS` in `todos.ts`. The host
  records each statement and rejects one that changed, so a shipped statement is never edited.
- **Nothing deletes a todo.** The trash button sets `removed_at`; clearing that column brings the
  todo back. There is no retention: finished todos stay readable through the arrows for good.
- **Copies are made before the data can change.** They are in `~/.bb/plugins/today/files/copies/`,
  and none is made while there are no todos:

  | File | Made | Kept |
  |---|---|---|
  | `schema-<n>.db` | At a plugin load that brings a new migration, before it runs (`n` migrations were applied). | All. |
  | `load-<UTC time>.db` | At a plugin load, before migrations run, when the newest one is over an hour old. | The newest 10. |
  | `daily-<day>.db` | Before the first write of a day; it holds the list as the day before left it. | The newest 14. |

  A copy that cannot be made is logged and does not block the write. `bb plugin remove` deletes
  this folder with the rest of `files/`; only `data.db` outlives a removal.

To restore a copy: `bb plugin disable today`, replace `data.db` with the copy and delete
`data.db-wal` and `data.db-shm` beside it, `bb plugin enable today`.

A live check must not change the user's todos. Tests use the fake host's database; on the running
plugin, read, or add a marked todo to a past day and remove it, and say so.

## How token usage is counted

The block reads nothing until «Обновить» is clicked; between clicks it shows the stored result and
the time of the last refresh. The first refresh reads every log; later
ones read only the files that grew since.

- **Sources.** A host entry (`host.ts`) on bb's primary host reads Claude Code's
  `~/.claude/projects/**/*.jsonl` (subagent and workflow-agent files under `<session>/subagents/`
  count toward their session) and Codex's `~/.codex/sessions` and `archived_sessions`. It reads only
  `.jsonl` files under those three folders, and a second account's (see "A second Claude Code account"), symlinks resolved. A file it cannot read is skipped with
  a warning in the plugin log and tried again at the next refresh.
  Session names come from Claude's desktop session files and Codex's `state_*.sqlite`.
- **Tokens** are all tokens of a reply: input, cache reads, cache writes and output. Claude repeats
  one reply's usage on several lines; `usage-parse.ts` counts each reply once.
- **The % of the limit** is an estimate. The provider plugins (`provider-claude-code`,
  `provider-codex`) report only the weekly window's current percent; Codex logs also carry past
  readings. Each reading gives a rate: percent per price-weighted token of that window (cache reads
  are cheap, output dear, Haiku and Sonnet lighter than Opus). A day's percent is its weighted tokens
  times the rate of the window it falls in, or of the nearest window read at 10% or more. Without
  such a reading the chart offers tokens only. A week with no reading of its own borrows another
  week's rate, so its days can add up to more or less than the real share; every refresh stores a reading of the
  current week.
- **«Все»** sums the tokens of the tabs beside it. Every account has a weekly limit of its own, so this
  tab has no «% лимита».
  A thread whose hidden workers ran under another provider is one session here and one on each of those tabs.
- **A session** is a bb thread when the log maps to one; a hidden worker thread is counted in its
  parent. Other sessions open in Claude Code or Codex by deep link (`session-link.tsx`).
- **A column** is stacked by project. A thread has its bb project; a Claude Code session outside bb gets the project whose
  folder it ran in, or a hidden folder inside it (`projectOfLog` in `usage.ts`), else «Вне bb». Threads bb keeps in no project are «Без проекта».
  Pointing at a day lists its projects.
- **A day's bars** are threads in their project's color. Child threads of any depth count toward the thread at the
  top: one bar can hold many sessions, and its tooltip says how many. The calendar counts each of them.
- **History outlives the logs.** Claude Code deletes logs after 30 days; the hourly totals stay in
  `data.db`. Nothing deletes a row except a re-read of the same file,
  or of a Codex log that moved to `archived_sessions`: the row of its old place goes, so it counts once.
- **Colors** follow projects: the ten with the most tokens over the days shown, all accounts together, have one each
  (`FILLS` in `usage-chart.ts`), so a color does not depend on the tab, and a project keeps
  its color while the page is open and the days change (`assignSlots`). The rest share a pale tint.
- **A change to how logs are parsed or listed** raises `SCAN_VERSION` in `usage.ts`. The next
  refresh marks every listed file (`read_offset = -1`) and re-reads it from the start, replacing its
  rows file by file; a refresh cut short resumes with the files still marked, and the old counts
  stay visible until replaced. The stored limit readings are then re-weighed with the new counts.

### A second Claude Code account

Claude Code keeps an account's login, settings and logs in its config folder (`CLAUDE_CONFIG_DIR`), so a
second account is a second folder. With `secondClaudeDir` set, the host also reads
`<secondClaudeDir>/projects/**/*.jsonl` the same way, stored under the provider `claude-second`; a folder
whose `projects` is the first account's, or a link to it, is left out, so nothing counts twice. A folder set for the first
time is listed in full at the next refresh, not only since the last one.

- **Threads.** bb threads whose provider is `secondClaudeProvider` link to these logs by their session id,
  as Claude Code threads do; a provider named for the first time maps its threads however old they are.
  The first account's and Codex's own providers stay theirs whatever the setting says.
- **The limit.** Each refresh asks the plugins that publish `provider-usage.v1` for a resource of
  `secondClaudeProvider` and reads its weekly window, as for the first account.
- **Links.** A session outside bb opens nowhere: Claude Code's deep links resume sessions of the first
  account only.
- **The archive.** `diskArchive` keeps its transcripts in `<diskArchive>/claude-second/projects`, see
  "What the disk cleanup may delete".
- Clearing the setting hides the tab; its rows stay in `data.db` and come back with the setting.

### The calendar

`usage_heat` returns the last 53 weeks by day; `heat-calendar.tsx` draws as many weeks as fit. A click
on a day opens its sessions in «По дням».

- **Measures.** «Токены» is everything; the token tooltip splits reads and writes. «Сообщения» counts what the user did: messages typed, ones sent while the agent worked included, and forms of questions
  answered, one per form (`isUserAction`). Messages between threads, notices, scripts and the first
  prompt of a child thread an agent started do not count. Approvals of a command are not in the logs.
  A top-level thread an agent started counts one message: bb records it as the user's. Checked against
  bb's own turn records. «Сессии» are counted as in the chart. A tooltip names only the chosen measure.
- **Steps** are fixed in `heat.ts`, so a day never changes color because of another. The token
  bounds, 50M, 150M, 400M and 1B, are about ×3 apart; Codex has a tenth of them, «Все» the full ones.
- **The split** is in `usage_detail`, written and dropped with `usage_hours`. A day whose logs were
  not read with it has none (`detail: null`).

## How a repair works

The icon before the title distinguishes open and draft PRs. The button at the other end shows the
first applicable status in priority order, from conflicts and failing checks through requested changes,
pending checks, review and passing checks. Expand it for all statuses. Ordinary links open GitHub.
Selecting «Починить конфликт» or «Починить CI» there
starts a visible agent thread in the bb project of the PR's repository. The row then shows a spinner,
«Ждёт ответа» or the way to the ended thread, and offers another repair while the PR is still broken.

- **The request** (`fixPrompt` in `fixes.ts`) covers the repair, the commit and the push to the PR's
  branch. Whether
  the push asks first depends on the rules of that project: check them before adding it to `fixProjects`.
  The PR's title is left out of the request: it is
  text someone else can edit.
- **Nothing is stored by the plugin.** The PR's address is in the thread's metadata
  (`fixesPullRequest`), and the list asks bb for the plugin's unarchived visible threads. Archiving
  the thread removes it from the row.
- **The list is re-read** from GitHub after a repair thread settles (an open page asks at once), and
  from bb every 10 seconds while one is under way.
- **One thread at a time per PR.** A click while one is working or waiting leads to that thread, also
  when it is an older one the owner went back to.

`fixProjects` is a list; `command` is optional and opens the request when the project has a skill
for it. A repository that is not listed gets an explanation instead of a thread.

```json
[
  { "project": "~/work/mono", "repos": ["acme/mono"], "command": "/fix-pr" },
  { "project": "~/work/api", "repos": ["acme/api", "acme/common"] }
]
```

## How «Система» samples

The host reads `ps -A -o pid,ppid,time,%cpu,rss,comm` every 5 s (about 30 ms) and, on macOS, `vm_stat` and
`sysctl` for the memory bar and pressure; Linux reads `/proc/meminfo`. CPU is the change of a process's CPU
time between two samples, so 100 % is one core busy. RAM is the footprint `top -l 1 -stats pid,mem` reports,
the number Activity Monitor shows; `top` costs about half a second of CPU, so it runs every 15 s while a tab
is watched and every 60 s otherwise, and `rss` fills in between. The server keeps 120 samples (10 minutes) in
memory, about 6 MB; a reload starts the window again.

Processes are grouped by who started whom:

- A process is named by its outermost `.app`, else by the script an interpreter runs (`node`, `python`, `bun`, …,
  shown as «node · …»), else by its executable. `npx <pkg>` and `npm exec <pkg>` are named by the package.
- Shells and launchers (`sh`, `bash`, `zsh`, `env`, `nohup`, `caffeinate`, `timeout`, `uv`, `sudo`, …) and a
  child with its parent's name fold into the parent.
- Top rows with one name merge into one row; so do childless siblings with one name. A row for one process
  shows its PID, since sibling sessions of one program share a name.

The video card is read only while the tab is watched: `ioreg` tells how busy it is and how much of its time each process has
used, without admin rights. A share per process is the change between two samples, so it appears with the second one.
Work that one process does side by side is counted twice there, so the shares are scaled to what the card is busy.

### Playing while agents work

«Оптимизировать» in «Нагрузка» needs the `running-now` plugin, which does the work (its README lists what is let go and how it
comes back). Without it the button is not shown.

- The top line names what is full: the video card from 85 %, memory by macOS's own pressure, the processor from 80 %.
- «Играю и работаю» slows working threads and unloads finished ones. «Только игра» stops them all. Every row has its own switch.
- The tiles show what everything except the game takes now and what is left after the choice. It is a forecast from the shares
  measured now, not a promise of frames per second. After the click they compare with what was written down before it.
- «Вернуть всё» or ⌘Z brings everything back, «Вернуть» one row.
- A card in the corner appears when a game starts and after it has closed. It changes nothing by itself. It asks every
  15 seconds, and only while the window is visible.

## What the disk cleanup may delete

Session content and telemetry are never offered for deletion. When `diskArchive` names a folder, the plugin
copies new and grown Claude Code transcripts (`$CLAUDE_CONFIG_DIR/projects` or `~/.claude/projects`) to
`<diskArchive>/claude/projects` before each scan, as APFS clones, and a second account's
(`<secondClaudeDir>/projects`) to `<diskArchive>/claude-second/projects`. Transcripts hold whatever commands printed,
secrets included: keep that folder as safe as the originals. An archived copy is replaced only by a snapshot
that holds every byte of it, compared in full. Anything else, such as a file that shrank or changed
at the same size, goes beside it as `<name>.v<mtime>.jsonl`, and later growth continues that newest
version. The archive never deletes a copy; its temporary files live in `<diskArchive>/.partial`.

The decision is made twice: `disk-classify.ts` sorts what the scan found, and `disk-guard.ts`
checks every item again on the host right before it runs, without trusting the first.

| Kind | Safe, checked in advance | Ask, unchecked | Never offered |
|---|---|---|---|
| Linked worktree | PR merged per gh with its head equal to HEAD, nothing changed or untracked, idle 7 days. With submodules, also every submodule repository: no changes, no ignored files of its own, no stash, every commit on a remote |  Open PR, PR closed unmerged, no PR (also when the commit is already in the base branch), commits only on the local branch, gh unreachable, younger than 7 days | Main checkout, locked, a submodule failing any of those checks, changed files, ignored files of its own such as a `.env` that differs from the main checkout (git would delete them), a check that did not finish, a merge or rebase in progress, a process inside, a bb environment on it, a factory run not closed or without `record.json`, a detached HEAD seen on no remote, a folder under a sealed root |
| Records of deleted worktree folders | Every record points inside home | A record outside home or under `/Volumes`, which may be a drive not mounted | |
| Stand (`<prefix><N>-*`), or the volumes it left | Its `stand.json` names the containers, the run is closed (or its `record.json` has no status and every PR is merged or closed), every container stopped 7 days ago | The run is not closed, the containers are known only by name, a container never ran, gh unreachable | Any container running |
| Other Docker | Dangling images, build cache layers not used for 7 days | Stopped containers (their named volumes stay and show up later on their own), unused tagged images, volumes no container uses | Running containers, images in use |
| Package caches | uv, npm, pnpm, yarn, pip, go, through their own commands | Homebrew | Caches with no clean command of their own; the uv cache while a `uv` process runs, since it holds the cache lock |

The guard, whatever the scan said:

- Runs only these commands: `git worktree remove <path>`; `git worktree remove --force <path>` only for
  the worktree a submodule removal names, after the submodule checks below; `git worktree prune`,
  `docker rm -v`, `docker volume rm`, `docker rmi <sha256>`, `docker builder prune -a -f --filter until=168h`,
  `docker image prune -f`, and each cache's own clean command. Nothing else, and no `rm`.
- Refuses any path at, inside or above `~/.claude`, `~/.codex`, `~/.bb`, `diskArchive`,
  `~/Library`, `~/.ssh`, `~/.gnupg`, `~/.config`, `~/Documents`, `~/Desktop`, `~/Downloads`, `~/Pictures`,
  `$CLAUDE_CONFIG_DIR` and `$CODEX_HOME`, checked on the path and on its realpath, case-insensitively
  on macOS. In `~/.cursor` only `worktrees/<repo>/<name>` is allowed.
- Refuses home, `/`, `/Users`, anything less than three levels below home, any main checkout, and anything
  above them. Inside the runs folder only `runs/<KEY>/worktrees/<name>` is allowed.
- Reads a worktree again and refuses it if anything in it could be lost: changed or ignored files of
  its own, a check that did not finish, a process or a bb environment in it, commits on no branch, a
  factory run not closed. Branches stay.
- A worktree with submodules is removable only with `--force`, which skips git's own checks, so the
  guard makes them first, for every submodule repository the removal would take (checked out or only
  in the git dir's `modules/`): no changes, HEAD on the recorded commit, no merge or rebase, no ignored
  files of its own, no stash, no commit that a remote-tracking branch lacks (reflogs included), no branch
  without a same-named remote-tracking branch, no tag the main checkout's copy lacks, no worktrees of its
  own. A submodule git reports inactive (`-`) is still checked when its folder holds a checkout, and a
  module no longer listed is checked through its `core.worktree`. Remote-tracking branches are read as
  last fetched, without a new fetch. A submodule that moved since the scan changes the fingerprint and
  refuses the item.
- Removes only named volumes that carry the stand's own prefix, and only together with that stand.
- Refuses an item whose HEAD, branch, files or containers changed since the scan, or that a fresh read
  puts in a less sure group than the user saw («безопасно» that became «спросить»).
- The server takes a cleanup only from the scan the page showed, at most an hour old, and never sends
  the host an item that is kept, protected or missing from it. Every item is written to
  `disk_cleanup_log` as `pending` before the host acts and gets its outcome after; without that row
  nothing is deleted.
- A tool that refuses before touching anything (git on submodules or new changes, Docker on a volume
  in use, uv waiting for its lock, at most 30 s) is reported as «Не тронуто» with the reason in Russian;
  anything else is «Ошибка». «Последняя очистка» lists every removed item by kind.

### Harness runs

An agent harness (the code calls it a factory) may keep a folder per task. The scan understands this layout, and
a machine without it loses nothing:

```
<root>/<diskRunsFolder>/runs/TASK-12/
  record.json            { "status": "in_progress" | "delivered" | …, "prs": { "api": "<PR url>" } }
  stand.json             { "containers": { "db": "task12-db" } }
  worktrees/<repository>/
```

A run is closed when its status is `delivered`, `abandoned`, `handed_off` or `decided`; any other status keeps
its worktrees. `reviews/<KEY>/review_record.json` is read the same way. Containers and volumes named
`task12-…` or `task12_…` belong to the stand of run `TASK-12`. A setting that is not a plain folder name, or a
prefix with anything but Latin letters, stops the scan and the cleanup instead of widening them.

## How reports run

The tabs start only on a click. Each has its own queue, thread, stored reply and realtime
channel. Rerunning one leaves the other alone. The standup uses `standup_get` and `standup_run`,
the second report uses `second_report_get` and `second_report_run`.

- The thread is hidden: it stays out of the sidebar. «Тред» in the block opens it.
- When the thread's turn ends, its last reply becomes the window's text and the plugin stops the
  thread to release the agent process. A later reply in the same thread replaces the text.
- If the thread holds a question or a permission prompt, the block says so and offers to open it.
- «Обновить» starts a new thread and archives the previous one.
- A thread that finished while the plugin was not loaded is picked up when the plugin loads.

## Development

```
npm install --include=dev
npm run typecheck
npm test
bb plugin dev        # rebuild and reload on save
```

`gh` cannot be reached from a sandboxed shell, so the PR list is checked through the running bb.
`bb plugin rpc call` takes its input from a file (`--input-file`; without one the input is null):

```
echo '{"refresh":true}' > /tmp/in.json && bb plugin rpc call today prs_list --input-file /tmp/in.json --json
bb plugin rpc call today usage_refresh --json
bb plugin rpc call today disk_view --json     # the last scan; disk_refresh starts a new one
echo '{"at":null,"open":[],"series":true}' > /tmp/in.json && bb plugin rpc call today system_view --input-file /tmp/in.json --json
echo '{"provider":"claude-code","to":"<YYYY-MM-DD>"}' > /tmp/in.json && bb plugin rpc call today usage_view --input-file /tmp/in.json --json
```
