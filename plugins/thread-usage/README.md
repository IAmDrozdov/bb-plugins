# Thread usage for bb

Open **Thread usage** from the thread actions menu or right-click a sidebar thread. The same action in the right panel opens a persistent tab. **Refresh** takes another snapshot. The plugin runs on demand and keeps no database.

## Reading the report

- **Timeline** puts the selected thread, its descendants and workflow workers on a shared axis. Hover, focus or tap a segment for details. Turn labels include the responses that ended during that turn. Select a thread title to focus on it. Use **Show all** to return. Clear **Hide idle gaps** to view wall-clock time.
- **LLM calls** shows the recorded model and action, time and token breakdown per response. Search and sort by tokens or duration. An aggregate contributes to the token total only. A plus after the count indicates that more usage is available as aggregates.
- **Tools** ranks tools by active time and lists individual runs and outcomes. Select a tool to filter. Tool arguments, raw outputs and message bodies are omitted.
- **Workflows** shows names, phases, step status, cache hits, retries and available worker links. Workflow totals use the linked workers, including retained attempts. Cached steps do not add a new worker. Provider-reported step totals are shown separately.

Input includes fresh tokens, cache reads and cache writes. Reasoning tokens, when available, are part of output. Repeated context is counted each time it was processed. This is a usage report, not a billing estimate.

Elapsed time runs from the first to the last observed activity. Active time merges overlapping intervals across the selected threads. Tool, model and workflow durations can overlap. Idle time is the gap between active intervals. LLM durations are estimates based on recorded request boundaries, tool results and response timestamps and may include other waiting time.

## Sources and limits

The server reads bb events through the SDK. It includes hidden and archived descendants. The Workflows plugin creates hidden workers linked to their owner. The report uses worker metadata, workflow previews, active runs and the latest run to discover these, and calls the Workflows plugin for details. Historical runs without any retained reference may be missing. Deleted threads are unavailable.

On the thread’s machine a host entry reads matching JSONL session files in the standard Codex sessions and archived_sessions folders and Claude Code projects folder. It respects CODEX_HOME and CLAUDE_CONFIG_DIR in the host process. Only structured usage metadata leaves the host. Claude blocks with one request ID are grouped. Native Claude subagent files are counted within the owning thread and shown separately. The report includes thread titles and labels supplied by bb and Workflows.

If the host or journal is unavailable, the plugin uses saved bb token counters. The remaining history can contain only a cumulative snapshot or cover just part of the original session. Missing responses, provider-internal operations without telemetry, deleted history and exact network latency cannot be reconstructed. The UI flags incomplete counters. Zero-width intervals show events whose timing was unavailable or instantaneous.

## Development

Run `npm ci --include=dev`, `npm run typecheck`, `npm test` and `bb plugin build` in this directory. Use `bb plugin install .` for a new installation or `bb plugin reload thread-usage` after rebuilding the installed path.
