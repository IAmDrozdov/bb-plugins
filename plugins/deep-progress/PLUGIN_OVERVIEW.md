## What you get

Right-click a thread and choose **Deep Progress**. A window opens with the thread and all its child threads: who works, who needs an answer, who failed, and the plan step each one is on.

- **Progress** shows the plan, the latest action and message, background tasks and open questions. Once two plan steps have been measured, it adds the time when the plan may end.
- **Readiness** puts the request beside the plan, the recognized test, build and lint runs, and the file edits. It marks a check that ran before the latest edits or before your latest follow-up, and points out restrictions that a change may have broken.

Each fact names its source, so the agent's words stay apart from the log.

## Estimate with Claude

When a plan gives no time, you can ask Claude for a range and a short review. Nothing is sent until you ask. Claude then gets parts of the task and the reply, plan steps, file names and check results. It does not get file contents or command output. What looks like a password, a token or a key is hidden by patterns, which can miss some.

A thread can be estimated once in two minutes. An auto mode, off at first, repeats the estimate of one thread when its data changes. The range is a guess, not a promise.

## Requirements and limits

- The estimate needs Claude Code, signed in on the machine that runs the bb server, and uses the limits of your Claude subscription. Everything else works without it.
- Long threads are read in part: the last 100 log items for Readiness. The window says when something is missing.
- A match between a request and a plan step is a hint from words and file names, not proof that the work is done.
- The window is in English or Russian, chosen in the plugin's settings.
