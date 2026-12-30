## What you get

- A row under the thread in the sidebar for each command and agent running in the background, with its description and running time. It goes away when the task ends.
- A tab in the thread's side panel, opened from the row. For a command: status, exit code and live output. For an agent: its prompt, its steps and its final report. A Stop button, which asks first, ends a task that bb can stop.
- A diagram of the command: the scripts and files that go in, the steps, the logs that come out. Click a file to read it, or a step to find it in the command.
- Links from bb's “Running background …” card to the same tab. A setting hides that card.

The interface is in English or Russian.

## What it reads

Task output and agent logs are read on the thread's machine, from the folders where Claude Code keeps them, while the tab is open. The diagram also shows text files named in the command, up to 256 KB each. Files named like secrets, such as `.env`, keys or `secrets.sh`, show only their name. The check goes by name, so a key written inside another script is shown with it.

The plugin sends nothing to outside services and keeps no copy of the output.

## Requirements and limits

- bb 0.52 or later. The rows and links rely on the markup of bb's sidebar and message field, so a bb update can hide them until the plugin is updated.
- Output is available for Claude Code tasks only.
- File paths are read the macOS and Linux way. Windows is not tested.
- Workflows and provider scripts are not listed.
- The diagram does not look inside scripts and does not show which step is running now.
