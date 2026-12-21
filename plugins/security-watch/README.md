# security-watch

Shows security audits inside bb's own Automations page. There is no page of its own: you run an audit
script as a bb automation, and this plugin replaces the plain text of each of its runs with a readable
row. The interface is in Russian.

Each row starts with a verdict and a short summary. A pending decision shows the change,
the deployment target, the checks and the available diff above «Выкатить» and «Отклонить правку».
The rollout still requires confirmation. In settings, expand «Проверки» to choose individual checks
or remove a folder from the list. A click opens the
details: proof, a fix and its way to the server, what was checked, findings, news, sources, messages.
The newest run that needs a look (it failed, found a danger, waits for a decision, has a fix on its way
or is not proven) is open from the start. In the plugin's settings, under «Что проверять», you edit the list of folders and what happens with a
finding.

The plugin does not audit anything. An audit script of yours, the engine, does the work and writes a
folder of records. The plugin reads that folder, edits one file in it and passes your decisions to
the engine.

## How a run finds its view

The engine ends its output with a line that names the run:

```
Опасного нет.

Прогон 20300514T071500Z
```

A failed run ends the first line of stderr with it, because that line is what bb shows:

```
Сервер не ответил за 60 секунд. Прогон 20300514T071500Z
```

bb keeps 200 characters of that line, so keep the reason under about 170.

On the page of an automation the plugin looks for such texts in the run list and puts its view in
front of each one. The text is hidden by a style rule that lives inside the view. No record, a record
that cannot be read, a view that crashes, a disabled plugin: the view goes, its rule goes with it, and
bb's text is back. A run that still goes has no text in bb's list yet; its progress is shown when the
list already holds at least one finished audit.

## Settings

| Key | Default | Meaning |
|---|---|---|
| `repoPath` | empty | Full path to the repository with the engine, such as `/Users/me/work/shop`. Required. |
| `engineScript` | `audit.py` | The engine's script, relative to that repository. It is run by `.venv/bin/python3` of the same repository. |
| `stateFolder` | empty | Full path to the folder of records. While it is empty, the environment variable `SECURITY_WATCH_STATE` is used. One of the two is required. |

Change them in Settings → Installed plugins, or with `bb plugin config security-watch set <key> <value>`.

The plugin stores nothing but these settings. They survive a reload and an install from another path;
`bb plugin remove` deletes them. The records and the folder list belong to the engine's folder.

## What an engine must provide

### The folder

```
config.json          what to check and how to fix; also edited by the plugin
runs/<run-id>.json   one audit
fixes/<fix-id>.json  one fix
logs/<name>          logs that a fix's steps name
```

A run id is the UTC start time, `20300514T071500Z`. A fix id is a plain file name that starts with a
letter or a digit, such as `fix-20300514T071639Z`. Write a file beside its place and rename it over,
so a reader never sees half of it. A link in place of a file is refused. Times are ISO 8601.

Every field below can be missing or wrong: the row then says less, and it is not green.

### `config.json`

```json
{
  "version": 1,
  "fixMode": "ask",
  "targets": [
    { "id": "shop", "name": "acme/shop", "path": "/Users/me/work/shop", "checks": ["server", "packages", "code", "infra"], "enabled": true }
  ]
}
```

`fixMode` is `off` (only report), `ask` (prepare a fix and wait) or `auto` (roll it out without a
question). The engine may keep keys of its own here, at the top and inside a target. The plugin
changes one thing at a time and keeps every key it does not know.

### `runs/<run-id>.json`

```json
{
  "startedAt": "2030-05-14T07:15:00Z",
  "finishedAt": "2030-05-14T07:16:33Z",
  "status": "ok",
  "verdict": "danger",
  "headline": "Готовлю исправление: acme-upload.",
  "error": null,
  "proof": [{ "title": "Сервер ответил этому прогону", "status": "ok", "note": "07:15:40, код a1b2" }],
  "proofLine": "342 пакета с сервера, 4 базы",
  "targets": [{
    "id": "shop", "name": "acme/shop", "path": "/Users/me/work/shop", "status": "ok",
    "checks": [{ "id": "packages", "title": "Пакеты", "status": "ok", "durationMs": 4100, "scope": "package-lock.json", "findings": 1, "details": [] }]
  }],
  "sources": [{ "id": "advisories", "title": "База уязвимостей", "status": "ok", "asOf": "2030-05-14T05:00:00Z", "note": "" }],
  "news": { "seen": 21, "aboutUs": 0, "kept": 0, "items": [] },
  "findings": [{
    "key": "shop|acme-upload|DEMO-3000", "ids": ["DEMO-3000"], "target": "shop", "check": "packages",
    "component": "acme-upload", "where": ["package-lock.json"], "installed": "4.2.0", "fixed": "4.2.1",
    "severity": "high", "exploited": false, "epss": 0.11, "internetFacing": true,
    "title": "Загруженный файл попадает за пределы своей папки", "url": "https://example.com/DEMO-3000",
    "decision": "fix", "reason": "Магазин принимает файлы от покупателей.", "state": "open", "isNew": true,
    "firstSeenAt": "2030-05-14T07:15:00Z", "fixId": "fix-20300514T071639Z"
  }],
  "fixIds": ["fix-20300514T071639Z"],
  "messages": [{ "at": "2030-05-14T07:16:33Z", "text": "Есть исправление", "sent": true }]
}
```

| Field | Values |
|---|---|
| `status` | `running`, `ok`, `failed`. A run that says `running` for over 20 minutes is shown as broken off. |
| `verdict` | `clean`, `notice` (findings, none dangerous), `danger` |
| `error` | `{ "stage": "…", "message": "…" }` of a failed run |
| `proof`, check, source `status` | `ok`, `failed`; a check also `pending`, `running`, `skipped` |
| finding `severity` | `critical`, `high`, `medium`, `low`, `unknown` |
| finding `decision` | `silent`, `weekly`, `message`, `fix`, `stop` |
| finding `state` | `open`, `fixed`, `known` (it was there before the first audit) |

A row is green only when the verdict is `clean` or `notice`, or when every dangerous finding (`decision`
is `stop`, `fix` or `message`) has a fix of this run that is `done`. It also needs a `proof` list with
every entry `ok`, and at least one check that is `ok` with none unfinished. A source that was not read is
named in the row but does not change its colour: the engine decides whether a run is good without it.

### `fixes/<fix-id>.json`

```json
{
  "target": "shop",
  "runId": "20300514T071500Z",
  "createdAt": "2030-05-14T07:16:39Z",
  "finishedAt": null,
  "status": "awaiting-approval",
  "mode": "ask",
  "title": "acme-upload 4.2.0 → 4.2.1",
  "why": "DEMO-3000, высокая.",
  "changes": [{ "component": "acme-upload", "from": "4.2.0", "to": "4.2.1", "file": "package-lock.json" }],
  "diff": "diff --git a/package-lock.json b/package-lock.json\n…",
  "gates": [{ "id": 1, "title": "Меняется один пакет", "status": "ok", "note": "" }],
  "steps": [{ "id": "checks", "group": "cicd", "title": "Тесты", "status": "ok", "startedAt": "2030-05-14T07:17:00Z", "finishedAt": "2030-05-14T07:17:48Z", "note": "", "log": "fix-20300514T071639Z-checks.log" }],
  "approval": { "required": true, "decision": null, "at": null },
  "commit": null
}
```

| Field | Values |
|---|---|
| `status` | `preparing`, `awaiting-approval`, `running`, then `done`, `failed`, `rolled-back`, `rejected`, `blocked` or `expired` |
| gate `status` | `ok`, `blocked`, `skipped`, `pending` (checked later, such as right before the rollout) |
| step `status` | `pending`, `running`, `waiting`, `ok`, `failed`, `skipped` |
| step `group` | `cicd`, or anything else for the preparation |
| `commit` | `{ "hash": "…", "pushed": true, "note": "" }` |

The `note` of the failed step is the reason the row shows. Keep the record fresh while a fix moves:
untouched for an hour it is shown as stopped. A fix that waits or moves while its run is not in bb's
list, such as one found by a run from a terminal, is shown inside the newest row.

### The commands

The plugin runs `<repoPath>/.venv/bin/python3 <repoPath>/<engineScript> <command>` with the folder of
records in `SECURITY_WATCH_STATE` and without bb's own variables. Each command answers within 30
seconds with one JSON object on stdout. `{"error": "…"}` is a refusal, and its text is shown.

| Command | Answer |
|---|---|
| `describe` | `{"serverCapable": ["/Users/me/work/shop"], "fixable": ["/Users/me/work/shop"]}`: folders whose live server it can check, and folders it can fix |
| `approve <fix-id>` | `{"ok": true}` at once; the rollout goes on in a process of its own |
| `reject <fix-id>` | `{"ok": true}` |

**The engine is the guard, not this plugin.** The plugin asks before «Выкатить», refuses a fix that
changed since you saw it, and for five minutes refuses a second decision when the first one was taken or
got no clear answer. It keeps that in memory, so a reload forgets it: `approve` must refuse a fix that no
longer waits. All this stops a slip, not a program. Whatever runs under your account can call the same
commands or edit `config.json`. An engine that can change a live server must check every condition itself,
and should ask you in a way a local process cannot answer.

The automation itself runs a command of the engine's own choice; the plugin never starts an audit.

## Development

```
npm install
npm test
npm run typecheck
bb plugin build .
```

`npm run fixtures -- <folder>` writes a made-up shop: records, a config and a stand-in engine that
plays a run and a rollout in seconds and touches nothing. It prints the commands for the settings.

| Option | Meaning |
|---|---|
| `--scenario waiting` | `waiting` (default), `moving`, `running` or `clean` |
| `--runs 30` | How many audits |
| `--db <file> --automation <id>` | Also replaces the run list of an automation, for pictures |

`--db` takes `<data folder>/plugins/automations/data.db` of a throwaway bb server, and refuses one in
your home folder. Create a script automation there first; with
`SECURITY_WATCH_STATE=<folder>/state <folder>/shop/.venv/bin/python3 <folder>/shop/audit.ts run` as
its script, «Run now» plays an audit. Reload the page after filling the list.

| File | What it holds |
|---|---|
| `attach.ts` | Finds audits in bb's run list and keeps a place for a view beside each |
| `runs-overlay.tsx` | Which record goes to which place, what is open, the guard around each row |
| `run-row.tsx`, `run-view.tsx`, `fix-view.tsx` | A row, its details, a fix |
| `settings-view.tsx` | Folders, checks, what to do with findings |
| `verdict.ts`, `text.ts` | What a run is called; Russian words |
| `ui.tsx`, `motion.tsx` | Shared pieces, animated height |
| `contract.ts` | RPC methods, shared by the server and the app |
| `server.ts` | Settings, RPC handlers, the background service |
| `model.ts`, `store.ts` | Lenient schemas; bounded, read-only access to the records |
| `live.ts` | Watches the folder while nothing happens, reads it every second while something goes |
| `config.ts` | The only writer: atomic edits of `config.json` |
| `engine.ts` | Runs the engine's commands |

Rules that are easy to break:

- The view only adds elements to bb's page. It never changes, moves or removes one of bb's.
- Never hide a text without a view in its place: the hiding rule stays inside the view.
- Records are untrusted. Every field has a fallback, text is never HTML, only `https:` links become
  links, sizes are bounded.
- The browser never sends a file name. A log is asked for by fix and step, the name comes from the
  record, and both are checked against `ID_PATTERN`.
- The engine gets an argv array, never a shell line.
