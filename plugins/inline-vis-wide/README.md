# Wide HTML previews & narration

Click **Expand** on an HTML preview to fill the whole window, over the sidebar
and the chat. Click **Back to chat** to return. Esc does the same while focus is outside the preview:
bb's preview frame does not forward keys.

Drag the left or right edge of a preview to set its width, from the text column to the whole chat. Both edges move, and
every preview takes that width, `::report` frames of Reply Forms too. The last 16px a side snap to the whole chat,
and then it fills the chat in every window. A double click on the edge brings the usual width back. The browser keeps it in
`localStorage` (`bb-chat-document-width`). The grips are `frame-width.ts` with `frame-width.css`,
the same files as in `reply-forms/lib`.

Everything else is in the **•••** menu beside Expand: **Open in browser** (previews of a file), **Open in sidebar**
or **Show source** (bb's own button, moved here), **Save** and **Narrate**. On a `::report` frame of Reply Forms the
same menu also holds that plugin's items; either plugin works alone. The menu is `frame-menu.ts` with
`frame-menu.css`, the same files as in `reply-forms/lib`.

Click **Narrate** (or **Озвучить** on a Russian report toolbar) to start a visible child thread for the selected report.
The child runs on the same agent as the thread it starts from (Sonnet under
Claude Code, the provider's default model under Codex or any other agent) and
adapts the report into a spoken script. The Mac running bb
synthesizes that script using its local Russian or English voice. The child
thread contains an audio player and a downloadable M4A file.

The report may hold text from anywhere, so the child never gets full access: it runs in `auto`, or in
`accept-edits` when the parent does. Hidden elements and data blocks of the page are left out.

## CLI and SDK

- `bb report-audio start path/to/report.html` starts the same workflow from
  a thread with a workspace.
- `bb report-audio render --text-stdin` reads one line of narration, writes
  `report-narration.m4a` into the current thread's storage, and prints its
  audio player directive.
- The plugin RPC `start` takes `{ threadId, title, report }` and returns
  `{ threadId, projectId }`. The report is text with any relevant headings
  and tables included.

## Saved reports

Click **Save** (or **Сохранить**) in the ••• menu of an HTML preview. The item turns into **Remove from
saved**: a second click takes the version back. Then open the thread's **Saved**
tab in the right sidebar. Pick a report to render the selected version. The
version picker keeps previous captures of the same file. Saving the same
displayed version twice keeps one copy. If the file changed on disk, reload
its preview before saving the new version. Linked assets are captured when
they are embedded in the preview.

**Open source in chat** reveals the message where the selected version was
saved. The sidebar preview uses the captured version. **Delete version** asks once more and
removes that version for good.

Use `bb report-audio saved save <file>`, `bb report-audio saved list`,
`bb report-audio saved read <id>`, and `bb report-audio saved remove <id>` from the thread for the same store. SDK
callers can use `save`, `find_saved`, `list_saved`, `read_saved`, and `remove_saved` RPCs.
