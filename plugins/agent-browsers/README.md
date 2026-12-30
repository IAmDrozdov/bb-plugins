# bb-plugin-agent-browsers

Two Chrome browsers only for agents, for work and personal sites. You sign in once. Agents use them without the
«Allow remote debugging?» question, and your own Chrome stays yours. When a site asks for a password or a check, you
do it on the browser's live screen in bb, from a phone too.

macOS only: the browsers run on the machine of the bb server.

## Set up

1. `bb plugin config agent-browsers set enabled true` keeps both browsers running, without a window, and starts them again after
   a crash or a quit.
2. Point the agents' tools at them:

   ```sh
   claude mcp add -s user chrome-devtools -- npx -y chrome-devtools-mcp@latest --browserUrl http://127.0.0.1:9333
   claude mcp add -s user chrome-personal -- npx -y chrome-devtools-mcp@latest --browserUrl http://127.0.0.1:9334
   ```
3. Put the sites where you sign in yourself into the setting `sites`: Google first, then those that have no Google
   button, `{"work":["https://…"],"personal":["https://…"]}`. Run `bb agent-browser open-sites --browser work`, then
   `personal`, and sign in on the live screen, or in a window on the Mac with `--without-port`. An agent signs in to the
   others through Google.

## With a window or without

The browsers have no window and no icon in the Dock: with a window, every tab that a page opens brings Chrome to the
front. Chrome says in its name to sites that it runs like this (`HeadlessChrome`), and some of them, those behind
Cloudflare first of all, then ask "Verify you are human". The plugin does not hide that name. For such sites:

- `bb plugin config agent-browsers set windows personal` gives that browser a window from its next start. The plugin keeps
  the window hidden, as Cmd+H does, and hides it again after a link from a chat. A tab that a page opens shows it for a
  moment while you watch that page in bb; when only an agent is there, the window stays in front until you hide it.
- Sign-ins stay when a browser changes from one way to the other: `bb agent-browser restart --browser <id>`.

## Language

English, or Russian with `bb plugin config agent-browsers set language ru`.

## The page

**Agent Browsers** in the navigation, or in the **+** list of a thread's side panel, shows the live screen of one browser: its tabs, address and picture.

- A tap is a click, a slide scrolls, a long press holds the button down.
- The field under the picture types into the page: tap a field on the picture first.
- The page inside takes the size and the density of your screen: quick frames while it moves, an exact picture as soon as it
  rests. So it is on one screen at a time; the other one offers to bring it over.
- A sign-in window that a site opens takes the screen and gives it back.
- While a screen is open, passkeys are refused: macOS asks for the fingerprint in a window of its own, which the screen
  cannot show. Choose "another way" on the page: a password or a code.
- An orange dot marks a browser where an agent waits for you. **Done** sends the agent on, × removes the request without
  a word to it.
- In the thread the same requests are short orange lines at the top right, like the code map of an editor: a click opens the
  list. In a narrow pane and on a phone it is one line under the header. The corner is a CSS offset inside bb's own rail
  (`.ab-mark`): if bb changes that markup, the lines move back to the middle of the rail.

## Links from chats

With `openLinks` on, a click on a link in a thread's messages opens the page beside the chat, in the browser where you are
signed in, instead of bb's own browser, which knows no account.

- **Whose link it is:** the setting `links`, `{"work":["github.com/acme"],"personal":["github.com/me"]}`, by the longest
  address that covers the link: a site covers its subdomains, a path what is under it. Other links of a project in
  `workFolders` go to the work browser, the rest to the personal one. The switch above the page opens it in the other browser.
- With a mouse the page works like a page: click, type, select, Cmd+C. ↗ opens it in your own browser.
- bb keeps its usual way for a click with Cmd, Ctrl, Shift or Option held, for servers on this computer and network, and
  when the browser does not run.
- Closing the tab in bb closes it in Chrome.
- A link is found by bb's own markup, `[data-timeline-row-id^="<thread id>:"]` around a message: if bb changes it, links open
  in bb's browser again.
- The same tab without a link, from the panel's **+** list, shows both browsers.

## Commands

| Command | What it does |
|---|---|
| `bb agent-browser status` | How each browser runs, its address, the note from the setting `accounts`, who waits for the user |
| `bb agent-browser ask --browser <id> --why <text> [--url <address>]` | Asks the user for help: a notification, and a line in the thread's list for the user |
| `bb agent-browser withdraw --browser <id>` | Takes that request back when the user answered in the chat |
| `bb agent-browser open-sites --browser <id> [--without-port]` | Opens the sites to sign in to: as tabs of the live screen, or in a window on the Mac |
| `bb agent-browser restart --browser <id>` | Closes the browser and starts it for agents |

## What to know

- **Where sign-ins live:** `<data folder>/agent-browsers/<id>`, an ordinary Chrome profile. Removing the plugin leaves it.
  Chrome does not use the Keychain there, so its cookies are as safe as the disk is.
- **Who can use them:** any program that runs under your user can drive these browsers through ports 9333 and 9334, and
  read what you are signed in to. Sign in only to what agents need.
- **The live screen** goes through bb's own server: whoever can open your bb can use it. Before you let bb out of this
  machine, turn on "Require sign-in" in its settings.
- When they have a window, the work one is blue and the personal one green.
- Chrome's own account is off in these profiles, so a work account does not make them managed.
- Requests for help are kept in kv until **Done**, ×, or until the thread is archived.

## Develop

`scripts/test.sh agent-browsers`. `REAL_CHROME=1 npx vitest run test/real-chrome` runs the screen, a sign-in through
another window, a held button, a dialog and a restart on two browsers without a window and with throwaway profiles.
