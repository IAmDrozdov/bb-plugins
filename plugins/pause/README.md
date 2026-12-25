# bb-plugin-pause

A **Pause** button in the sidebar footer: stop every running thread or the ones you pick, end what they left on the CPU,
and send them on later, one after another.

![The card](screenshots/card.png)

## What it does

- **The list** shows threads that work now or keep the CPU busy, a child under its parent, with the share of a core they take.
  Everything is ticked. An arrow opens a thread's processes; the cross ends one of them.
- **Automations** that are on are listed below with their next time, ticked as well. Pause turns the ticked ones off, resume turns
  them on. A one-shot whose time passed during the pause never starts by itself: **Run** (`Запустить`) starts it once, the cross
  takes it off the list. One that was run by hand after its time leaves the list.
- **Pause** stops the ticked threads, children before parents, and for half a minute ends their processes that take
  10% of a core or more: SIGTERM, then SIGKILL after three seconds. Quiet processes (an idle dev server) stay and are listed below.
- **While paused**, messages from agents and from bb itself wait in the thread's queue: a parent cannot wake a paused child,
  an automation that writes to a thread waits too. With everything on pause this holds for all threads.
- **Your own message** always goes through and takes that thread off the pause. So does **Send now** on a waiting message.
- **Resume** sends threads on one at a time, children first, 20 seconds apart, and tells each which processes were ended.
- A pause is kept in the plugin's database and outlives a restart. An orange dot on the button shows that something is paused.
  Turning the plugin off lets the waiting messages go.

## Which processes it touches

bb gives each agent `BB_THREAD_ID`, and whatever the agent starts inherits it, even after the agent is gone. The machine side
reads it with `ps -E`, keeps only the thread id and sends base names and numbers to the page: no arguments, no environment.
Before a signal it looks again and checks the pid, the start time and the thread.

Never ended: the agent with its own parts (MCP servers), bb's programs, what runs in a bb terminal, processes of threads this
bb does not know. An app the agent opened with `open` is listed as an app; a pause leaves it, only the cross ends it.

Limits:

- macOS only. Elsewhere threads are paused, processes are not listed.
- Only the machine bb runs on. Threads on other machines are paused without their processes.
- Containers run outside the agent's process tree and are not seen. A script that an automation has already started runs on.

## Settings

| Key | Meaning | Default |
|---|---|---|
| `busyCpu` | From how many percent of a core a process is ended on pause | 10 |
| `resumeGap` | Seconds between threads when they go on | 20 |

Automations are read and switched through the RPC of bb's built-in `automations` plugin (`automations_overview`, `_runs`,
`_pause`, `_resume`, `_run`). With that plugin off, the card lists none that are on.

The orange dot relies on one selector of bb's markup: `[data-footer-item="plugin:pause/pause"]`. The opening motion relies on
the `section` bb draws around a footer card. Without them the card works the same, without the dot and the motion.

## Develop

`scripts/test.sh pause`, then `bb plugin reload pause`. Processes: `processes.ts` and `host.ts`; what waits: `hold.ts`;
order of stopping and resuming: `pauser.ts`; automations: `schedules.ts`.
