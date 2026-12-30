# bb-plugin-mcp-sign-in

bb reports an MCP server without credentials as text (`MCP server "x" needs you to sign in
again`). This plugin puts **Sign in with browser ↗** beside that text. The action opens the OAuth flow.
While sign-in is pending, the warning links back to the browser. After success, a notice explains
when the tools will be available. A failed attempt can be retried in place.

## How it works

1. bb's `provider/warning` event carries `mcpSignIn.server`. `claude mcp get <server>` then
   confirms the server still waits (cached for 30 s), so a server signed in elsewhere shows no
   button.
2. bb has no slot for its own timeline rows, so an app overlay finds them by
   `data-timeline-row-id` (`<threadId>:op:warning:<event sequence>`) and adds the button after the
   row's title with a portal. If a bb update changes the title markup, the button moves below the
   row's text. If it changes the id, the button disappears; bb itself is not affected.
3. The button runs `claude mcp login <server>` on the thread's machine, in the thread's folder.
   It runs in a bb terminal because the command refuses to start without a TTY. The login is kept
   in kv and picked up again after a plugin reload.
4. A loaded Claude session keeps `needs-auth` after the login.
   So every idle thread on that machine that was warned about the server is stopped with
   `threads.stop`, which unloads the agent and keeps the thread. The next message starts an agent
   with the new credentials. A thread that is running, or has background tasks, is unloaded at a
   later `thread.idle`.

The sign-in page returns to an address on the thread's machine: finish it in a browser there. On a phone it does not arrive.

It needs `claude` on the PATH of the thread's machine, in a version that has `claude mcp login`. The path from bb's
`BB_CLAUDE_CODE_EXECUTABLE` is not used.

Claude Code threads only. claude.ai connectors are not covered: bb raises no warning for them.

## Develop

`npm install`, `npm test`, `npm run typecheck`, then `bb plugin reload mcp-sign-in`.
