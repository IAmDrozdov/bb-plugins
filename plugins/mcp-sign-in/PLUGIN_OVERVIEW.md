When the login of an MCP server expires, bb writes in the chat that the server needs you to sign in again, and tells you to run `/mcp` in Claude Code on the machine of the thread. This plugin puts a button beside that line.

## What you get

- **Sign in with browser** opens the sign-in page of the server.
- While the page waits for you, the warning links back to it.
- After the sign-in a notice says when the tools will be there. A failed attempt can be repeated in place.
- A server you have signed in to elsewhere shows no button.

## How it works

The button runs `claude mcp login` in a bb terminal on the thread's machine. A Claude session that is already loaded does not notice a new login, so the plugin unloads the idle threads on that machine that were warned about the server. The threads stay, and the next message starts the agent with the tools. A thread that is working is left alone until its turn ends.

## Requirements and limits

- `claude` on the PATH of the machine the thread runs on, in a version that has `claude mcp login`.
- Claude Code threads only: the same warning in a Codex thread gets no button.
- Servers from Claude Code's own configuration only. Connectors of claude.ai are not covered.
- The sign-in page returns to an address on the thread's machine, so finish it in a browser on that machine, not on a phone.
