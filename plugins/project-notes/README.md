# Project Notes

A short plain-text note per bb project. The button sits on the project's row in the sidebar, left of
bb's New thread button, and opens a small window with one multiline field.

- The button appears with bb's own row buttons, on hover or keyboard focus; on a touch screen it is
  there for a project with a note and, without one, only while the project is unfolded. A project with a note has a filled icon, and hovering the icon shows the text.
- There is no save button. The text is saved 0.4 s after the last keystroke and when the window closes.
  If a save fails, a message says so, the text stays in the window, and the next edit, close or
  reconnect saves it again. **Retry** retries from the open note. "Saving…" appears only if
  the save takes longer than 650 ms. On phones, **Done** closes the editor and flushes changes.
- The same note is shown in every window of this bb. When two windows edit one note, the last save wins.
- Threads outside projects have no note: bb draws no project row for them.

The window is in English, or in Russian with `bb plugin config project-notes set language ru`.

## How notes are stored

Notes cannot be recreated, so they live in the plugin's own SQLite database
(`bb.storage.database()`, the file `~/.bb/plugins/project-notes/data.db`), table `notes`, one row per
project id. They survive a plugin reload, a move to another path, a bb update and `bb plugin remove`.
A note also stays when its project is removed from bb.

Rules the code keeps, and a change to this plugin must keep:

- **The shape changes only by appending** a statement to `MIGRATIONS` in `notes.ts`.
- **Nothing deletes a note.** Clearing the field saves an empty text.
- **Copies are made before the data can change**, in `~/.bb/plugins/project-notes/files/copies/`:
  `load-<UTC time>.db` at every plugin load that finds notes, before migrations run (the newest 10
  stay), and `daily-<day>.db` before the first write of a day (the newest 14 stay). A copy that cannot
  be made is logged and does not block the write. `bb plugin remove` deletes the copies, not `data.db`.

To restore a copy: `bb plugin disable project-notes`, replace `data.db` with the copy and delete
`data.db-wal` and `data.db-shm` beside it, `bb plugin enable project-notes`.

## If the button disappears after a bb update

bb has no public slot on a project row, so the plugin places its button in the markup of the built-in
thread list (`project-rows.tsx`, the CSS in `app.tsx`): `data-sidebar-project-id`,
`data-sidebar="group-label"`, `data-sidebar-trailing-controls`, `data-sidebar-hover-actions-open`.
The notes themselves do not depend on it: `bb plugin rpc call project-notes list` prints them.

## Development

```
npm install --include=dev
npm run typecheck
npm test
bb plugin build . && bb plugin reload project-notes
```
