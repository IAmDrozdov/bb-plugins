Agents can split work into child threads, and bb tells the parent how each one ended. The interface only starts independent threads: **New thread in environment** opens one that reports to nobody. This plugin starts a thread as a child of another.

## What you get

- **New subthread** in the menu of a thread, in the sidebar and when it is open.
- A dialog with bb's own message field: model, permission mode, attachments and mentions work as they do everywhere else.
- The parent's project is filled in, and its environment too while that is active. Both can be changed before you send.
- The thread you have open stays in place. A message with an **Open** button leads to the new one.
- An unsent draft is kept for each parent.

## A button on the row

The action can also stand on a thread's row in the sidebar, where it shows on hover. Choose it under **Customize actions** in a row's menu, or run `bb thread-list prefs set rowActions` with `new-subthread/create` in the list. bb shows up to three such buttons.

## Good to know

Each time the child finishes, fails or is interrupted, bb wakes the parent with the result, also when the parent was idle. That is a turn of the parent's agent and counts toward its plan. `bb thread update <child> --parent-notifications off` stops this for a child.

The plugin stores nothing but the drafts and needs no account or service.
