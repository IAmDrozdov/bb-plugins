# bb-plugin-new-subthread

Adds **New subthread** (a bent arrow) to every thread's menu and to the sidebar row's quick actions.
It opens bb's composer in a dialog and creates the thread as a child of that row's thread.

- bb's own **New thread in environment** opens an independent thread; this one sets
  `parentThreadId`, so the parent is notified about the child's outcomes.
- The dialog names the parent. It starts on the parent's project and reuses its environment when available. Both can be changed there.
- After creation the open thread stays in place; the toast has an **Open** button.
- An unsent draft is kept per parent thread.

The button shows on hover once its key is in the thread list's quick actions (three at most):

```sh
bb thread-list prefs get rowActions
bb thread-list prefs set rowActions '["new-subthread/create", …]'
```

The model hint follows the native provider button and its title inside the dialog. If bb changes
that markup, the native picker still works without the hint.

## Develop

`npm install`, `npm test`, `npm run typecheck`, `npm run build`, then `bb plugin reload new-subthread`.
