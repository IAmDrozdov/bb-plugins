# Wide HTML previews & narration

Click **Expand** on an HTML preview to fill the whole window, over the sidebar
and the chat. Click **Back to chat** to return. Esc does the same while focus is outside the preview:
bb's preview frame does not forward keys.

Open **•••** and click **Narrate** (or **Озвучить** on a Russian report toolbar) to start a visible child thread for the selected report.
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

Click **Save** (or **Сохранить**) beside an HTML preview, then open the thread's **Saved**
tab in the right sidebar. Pick a report to render the selected version. The
version picker keeps previous captures of the same file. Saving the same
displayed version twice keeps one copy. If the file changed on disk, reload
its preview before saving the new version. Linked assets are captured when
they are embedded in the preview.

**Open source in chat** reveals the message where the selected version was
saved. The sidebar preview uses the captured version.

Use `bb report-audio saved save <file>`, `bb report-audio saved list`, and
`bb report-audio saved read <id>` from the thread for the same store. SDK
callers can use `save`, `list_saved`, and `read_saved` RPCs.
