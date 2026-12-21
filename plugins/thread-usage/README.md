# Thread usage for bb

Open **Thread usage** from the thread actions menu or right-click a sidebar thread. The same action in the right panel opens a persistent tab. **Refresh** takes another snapshot. The plugin runs on demand and keeps no database.

## Reading the report

- **Overview** compares active and idle time and breaks total tokens down by source. Percentages use all recorded tokens in the selection. Expand a thread to see input, output, cache counters and included subagents. **Focus timeline** isolates one thread. Use the scope picker to change the selection on any tab.
- **Timeline** puts the selected thread, its descendants and workflow workers on a shared axis. Hover, focus or tap a segment for details. Turn labels include the responses that ended during that turn. Select a thread title to focus on it. Use **Show all** to return. Clear **Hide idle gaps** to view wall-clock time. **Separate agents** splits subagent calls into lanes. With multiple threads, their calls start on their owning thread’s lane.
- **LLM calls** shows the recorded model and action, time and token breakdown per response. Search and sort by tokens or duration. An aggregate contributes to the token total only. A plus after the count indicates that more usage is available as aggregates.
- **Tools** ranks tools by active time and lists individual runs and outcomes. Select a tool to filter. Tool arguments, raw outputs and message bodies are omitted.
- **Workflows** shows names, phases, step status, cache hits, retries and available worker links. Workflow totals use the linked workers, including retained attempts. Cached steps do not add a new worker. Provider-reported step totals are shown separately.

Input includes fresh tokens, cache reads and cache writes. Reasoning tokens, when available, are part of output. Repeated context is counted each time it was processed. This is a usage report, not a billing estimate.

Elapsed time runs from the first to the last observed activity. Active time merges overlapping intervals across the selected threads. Tool, model and workflow durations can overlap. Idle time is the gap between active intervals. LLM durations are estimates based on recorded request boundaries, tool results and response timestamps and may include other waiting time.

## Sources and limits

The server reads bb events through the SDK. It includes hidden and archived descendants. The Workflows plugin creates hidden workers linked to their owner. The report uses worker metadata, workflow previews, active runs and the latest run to discover these, and calls the Workflows plugin for details. Historical runs without any retained reference may be missing. Deleted threads are unavailable.

On the thread’s machine a host entry reads matching JSONL session files in the standard Codex sessions and archived_sessions folders and Claude Code projects folder. It respects CODEX_HOME and CLAUDE_CONFIG_DIR in the host process. The usage request returns structured metadata only. Claude blocks with one request ID are grouped. Native Claude subagent files are counted within the owning thread and shown separately. The report includes thread titles and labels supplied by bb and Workflows.

If the host or journal is unavailable, the plugin uses saved bb token counters. The remaining history can contain only a cumulative snapshot or cover just part of the original session. Missing responses, provider-internal operations without telemetry, deleted history and exact network latency cannot be reconstructed. The UI flags incomplete counters. Zero-width intervals show events whose timing was unavailable or instantaneous.

## Claude Code workflow agents

In the workflow card above the composer, expand a phase and select an agent. The same details are available for recorded steps under **Thread usage → Workflows**. Switch between **Input** (the task) and **Output** (the recorded result), or **Expand** for a longer read. **Refresh** checks again for a running agent. Select the row again to close it. With keyboard focus on the live row, Enter or Space toggles details and Escape closes them.

Only opening an agent or refreshing it requests its text. A separate RPC reads the selected workflow event from bb. The machine uses the session and task from that event to locate the launch record or workflow snapshot, then the agent transcript and result in the session’s `subagents/workflows` folder. No client file path is accepted. Text goes through the bb server to the view as plain text. The plugin does not store it. The main usage report, including the CLI, omits prompts and results.

- If the exact record is missing, **Preview only** marks a fragment from bb. A pending result can be empty. Identical active cards with ambiguous matches are unavailable.
- The host reads up to 32 MiB for the session, 8 MiB for its workflow snapshot and 12 MiB each for the result journal and individual transcript. Long inputs and results are clipped at 64,000 characters and marked. A transcript’s input and output counts cover the agent’s model calls, including repeated context. The provider’s summary may use a different counting method. Cached results may show the original usage. These figures are separate from thread totals.
- The live card has no native agent action slot. `workflow-card.tsx` uses bb’s `[data-thread-window]`, `section[aria-label="Workflow"]`, the expanded `Workflow: …` toggle, `[data-detail-scroll]`, `[data-detail-scroll-area="base"]`, phase buttons with counts, `[data-icon-root]`, `[data-icon]` and agent names in `span[title]`. If the markup changes, the report remains available. The separate Workflows plugin’s own cards and worker links keep their normal behavior.

## Development

Run `npm ci --include=dev`, `npm run typecheck`, `npm test` and `bb plugin build` in this directory. Use `bb plugin install .` for a new installation or `bb plugin reload thread-usage` after rebuilding the installed path.
