# Deep Progress

Right-click a thread in the sidebar and choose **Deep Progress**. It opens for a child thread too.

![Two threads and the agent's plan](screenshots/tree.png)

The window is in English, or in Russian with `bb plugin config deep-progress set language ru`. Claude's estimate comes in the same language.

## What it shows

At the top are the states of the thread and its children. When several threads failed for the same reason in the same minute, the reason and the time appear once. A parent's turn can end while its children go on working.

A card shows the current plan step or the last known action, and the time of the latest event. Click the name for the start of the turn, the steps, a part of the agent's message, the tool, background tasks and questions. The message and the questions open in the thread; the arrow on the right opens the thread itself. **Turn finished** only means that the last reply ended. Whether the work is good is still yours to check.

State, message and tool come from the latest turn. When that turn began with a child's report or another system message, the plan and the questions stay from the turn that began with a task from the user or the parent, and the card says "The agent's plan from the turn of …". A plan from an earlier turn gives no time estimate.

**Other threads** holds finished and archived children, and those stopped before the parent's last working turn began. An archived child that still works stays at the top, and so do the parents of a working child. Errors and questions of threads that are not archived show at any age.

## Readiness

Open **Readiness** and pick a thread. Details load only for that one. Each section names its source: `messages`, `agent`, `log`, `bb` or `estimate`, so the agent's words do not mix with facts from the log.

![The request compared with the plan and the checks](screenshots/readiness.png)

- **Request.** The first task from the user or the parent and up to three latest follow-ups. Children's reports, system messages and messages from other threads do not count as a task. The first task and the latest follow-up are split into points: list items, or sentences when there is no list. Sentences with a restriction or a duty count beside a list too. At most 10 points from the first 6,000 characters. English and Russian requests are understood.
- **Link to the plan and the edits.** A point is linked to a step when the wording is the same, or when the step holds all of its key words (file names, acronyms, numbers) and enough common words. When several steps fit, none is named. A link to an edit is a file name in the point. Such a match can be a coincidence: check the code.
- **Restrictions.** A point with "don't", "not", "without", "never" and the like is never shown as done. When the plan has a similar step or the named file changed, the plugin asks you to check that the restriction still holds. Otherwise it says that the log cannot show it.
- **What the agent said.** Plan marks, a form with questions and the latest reply. This is not proof. A reply written after a child's report is marked.
- **Log facts.** Recognized runs of tests, builds, linters and type checks, and file edits.
  - "The command finished without an error" appears only when the result belongs to the check: it runs alone or in a chain of `&&`. In a pipeline, or after `||` or `;`, the code may belong to another command, so only a summary in the output counts.
  - Claude Code does not record the exit code of a command that succeeded. For one that failed, the code comes from the line `Exit code N` in its output.
  - The number of passed tests appears only with a recognized summary in the output. Partial runs, runs by a subagent and checks before the latest request are marked.
  - A check is marked when edits, or other commands that change files, came after it.
  - Edits made by shell commands, MCP and other tools may be missing from the list of edits.
- **Source.** Each record has the number and the time of its event. bb can open only messages, so the button goes to the nearest message before the event.
- **Related threads.** Unfinished children, to be checked on their own. A wait is known only from a running `bb thread wait` with exactly one thread id. Being a child does not mean that somebody waits for it.

It reads up to 100 latest finished log items after the first task, and up to 300 new ones on a refresh, and shows up to 12 files and 8 checks. When earlier events were not read, the section says where the reading began. A result is reused for 10 seconds and read again after a change in the thread. The plugin runs no commands from the thread.

## How to read the times

- **Running for** counts from the start of the current turn. **Event** is the time of the latest event seen. A lack of events alone does not prove that work is stuck.
- The bar is the share of finished steps in the agent's latest plan. Steps can take different times.
- The end of the plan appears after two measured moves from one step to the next: the median duration, times the steps left including the current one, from the start of that step. It disappears when the plan changed, several steps were closed at once, the start of a step was not among the events read, or the time has passed.
- No time is given for a plan from an earlier turn, or while the agent waits for answers.
- Confidence is medium with four or more measured steps when the longest took at most twice as long as the shortest. Otherwise it is low.
- For parallel plans the latest end is shown, only when every working thread has one, the data is complete and nothing is stopped, failed or waiting. What the parent does with the results cannot be predicted.

## Without a plan or measured steps

**Estimate with AI** in the row of a working thread only opens the card. **Estimate with Claude** sends the request. The same review is in **Readiness**, under **Forecast**. When the plan already gives a time or the turn has ended, **Review with Claude** judges readiness without a new time.

Claude compares the task with the results, suggests steps and, with enough data, gives a range for the time left. This is a model's guess, not the agent's plan or a proof. It changes no state in bb and does not count in the total. No time is shown while the thread waits for an answer or another thread, or has background work.

**What it needs.** `claude` on the PATH of the bb server, signed in, with support for `--safe-mode` and `--json-schema`.

**What it costs.** The estimate uses the limits of the Claude subscription that Claude Code is signed in to. An API key wins over the subscription when both are there, so the plugin starts Claude Code without the variables that hold one or choose a cloud account: `ANTHROPIC_*`, `CLAUDE_CODE_USE_*`, `CLAUDE_CODE_API_KEY*` and `AWS_BEARER_TOKEN_BEDROCK`. A gateway set by `ANTHROPIC_BASE_URL` is left out with them, so the sign-in to the subscription does not go there. It does not change Claude Code's own setup: a key in its settings (`apiKeyHelper`, `env`) or a sign-in with a Console account can still be used, and is billed.

**What is sent.** Nothing until you click or turn on **Auto**. Then Claude Code (Sonnet) gets the start of the task, up to three follow-ups, a part of the reply, the current action, how long the turn runs, the plan steps, the names of changed files, a summary of the checks and the number of children in each state. File contents, the full log and command output are not sent. It gets no tools, saves no session and writes nothing to the thread. These parts can hold personal data. Passwords, tokens and keys are replaced with `…`: after a name such as `password:` or `secret key =` the rest of the phrase goes, and links, long random strings and some long file names go too. This works by patterns, so some secrets can get through, for example an ordinary word without a colon or an equals sign ("the password is swordfish"), a value that reads like a sentence (`password: change me please`) or a value on the next line, and now and then harmless words are hidden. Do not rely on it for a task that holds a real password.

**How often.** At most once in two minutes for a thread. The server keeps this pause, so it also holds for other windows and for programs that call the plugin; a request that comes too early gets the seconds left, and the window names the time to try again. A failed answer counts too, because it may have used the limit. The pause stays when you clear the estimate or close the window, and is forgotten when the plugin reloads.

After the first estimate you can turn on **Auto** for one thread: it asks again when the data has changed, at most every two minutes, while the review is on screen. An error turns it off. **Clear** removes the estimate of that thread. Closing the window drops all estimates and the auto mode.

## Where the data comes from

The plugin reads the tree through bb's `experimental_listDescendants`, hidden and archived threads included. States come from the events of the latest turn, the current to-do list, pending approvals and background tasks. A `questions` form in a reply counts as waiting too. While the window is open and visible it refreshes about every 5 seconds during work and every 15 seconds at rest.

Who sent a request comes from the event `client/turn/requested`, which names the initiator and the sending thread. The request log is read back to the first task, at most 300 requests at a time.

A read takes the last 50 plan and state events and 32 tool and message events (6 for quiet threads). Older steps or messages can be missing, and the summary is then marked as incomplete. Events of archived threads that do not work are read only while **Other threads** is open. A shown part of a message is at most 300 characters, in **Readiness** 350 for a reply and 320 for the start of a request. The points of a request are shown in full. The plugin reads no session files, sends nothing to threads and writes no reports to disk. The server keeps up to 4,000 summaries and request logs and up to 30 readiness reviews in memory.

What bb's log cannot tell: that work is stuck, that the agent kept a restriction, that a test checks the right behavior, or whose plan it is when several subagents share one turn.

## Install and check

From the root of the repository run `scripts/install.sh deep-progress`. `language` is the only setting. To check the code, run `scripts/test.sh deep-progress`. The texts of both languages and the prompt for Claude are in `strings.ts`; the server sends codes, and the window turns them into words.
