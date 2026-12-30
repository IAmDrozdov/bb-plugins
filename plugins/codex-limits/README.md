# bb-plugin-codex-limits

A ChatGPT plan gives Codex a five-hour and a weekly window. When one is used up and the workspace has no bought credits,
Codex says "Your workspace is out of credits. Add credits to continue." bb takes it for a missing payment: the thread
stays failed. In fact the window opens again by itself.

With this plugin the chat says which limit ran out and when it opens, and the thread goes on by itself after that.

<img src="screenshots/note.png" width="600" alt="The note in the chat: the five-hour Codex limit is used up, when it opens, and that the thread goes on by itself">

One setting: the note is in English, or in Russian with `bb plugin config codex-limits set language ru`. The plugin buys nothing and switches nothing on: while the window is closed, the thread waits.

## How it works

**The retry** is bb's own Provider retry: one queued message, visible above the composer, with `bb provider-retry` to
look at it or cancel it. Provider retry skips limits marked `credits`, but first asks other plugins when the account is
free (`provider-retry.v1.availability`). This plugin answers for Codex threads:

1. The blocked window from the thread's last `provider/rateLimits/updated` event.
2. A thread whose first turn failed has no window there. Then the usage of the account is read from bb's Codex plugin,
   and threads of the machine that stop at the same time share one look. A used-up window it finds serves the next ones for a minute. When it cannot be read, an open page asks
   again every 20 seconds, for ten minutes after the error.
3. No used-up window: the plan has room, so Codex really asks for money. The plugin says nothing, bb's text stays and
   nothing is retried. A used-up cap on spending counts as this case, not as a window.

Provider retry waits up to 6 hours, so a weekly limit further away is not retried and the note says to continue the thread yourself.
To change it: `bb plugin config provider-retry set maximumWait "No limit"`.

**The note** stands in bb's error row. bb has no slot for its own rows, so an app overlay finds them by
`data-timeline-row-id` (`<threadId>:error:<event sequence>`), hides bb's text by CSS and adds the note with a portal. The
answer of Codex stays in the tooltip. If a bb update changes the id, bb's text is back; the retry does not depend on it.
The markup is named only in `rows.ts` and `app.css`.

What is stored: the window and its reset time per error, in kv under `blocks:<thread>`, because bb deletes old limit
events. It is deleted with the thread.

A thread that is open in the ChatGPT app at the reset does not go on: Codex lets one process write to a thread and answers
"already has an active writer". Close it there and press Continue.

## Develop

`scripts/test.sh codex-limits`. The demo bb has a stand-in Codex (`scripts/demo/codex.ts`) whose every turn hits the limit.
