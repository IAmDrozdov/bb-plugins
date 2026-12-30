# bb-plugin-agent-browsers

Two Chrome browsers only for agents, for work and personal sites. You sign in once. Agents use them without the
«Allow remote debugging?» question, and your own Chrome stays yours. When a site asks for a password or a check, you
do it on the browser's live screen in bb, from a phone too.

macOS only: the browsers run on the machine of the bb server.

## Set up

1. `bb plugin config agent-browsers set enabled true` keeps both browsers running, hidden, and starts them again after
   a crash or a quit.
2. Point the agents' tools at them:

   ```sh
   claude mcp add -s user chrome-devtools -- npx -y chrome-devtools-mcp@latest --browserUrl http://127.0.0.1:9333
   claude mcp add -s user chrome-personal -- npx -y chrome-devtools-mcp@latest --browserUrl http://127.0.0.1:9334
   ```
3. Put the sites where you sign in yourself into the setting `sites`: Google first, then those that have no Google
   button, `{"work":["https://…"],"personal":["https://…"]}`. Run `bb agent-browser open-sites --browser work`, then
   `personal`. An agent signs in to the others through Google.

## The page

**Браузеры агентов** in the navigation shows the live screen of one browser: its tabs, address and picture.

- A tap is a click, a slide scrolls, a long press holds the button down.
- The field under the picture types into the page: tap a field on the picture first.
- On a narrow screen the page inside takes its width. A sign-in window that a site opens takes the screen and gives it back.
- While a screen is open, passkeys are refused: macOS asks for the fingerprint in a window of its own, which the screen
  cannot show. Choose "another way" on the page: a password or a code.
- An orange dot marks a browser where an agent waits for you. **Готово** sends the agent on, × removes the request without
  a word to it.
- In the thread the same requests are short orange lines at the top right, like the code map of an editor: a click opens the
  list. In a narrow pane and on a phone it is one line under the header. The corner is a CSS offset inside bb's own rail
  (`.ab-mark`): if bb changes that markup, the lines move back to the middle of the rail.

## Commands

| Command | What it does |
|---|---|
| `bb agent-browser status` | How each browser runs, its address, the note from the setting `accounts`, who waits for the user |
| `bb agent-browser ask --browser <id> --why <text> [--url <address>]` | Asks the user for help: a notification, and a line in the thread's list for the user |
| `bb agent-browser withdraw --browser <id>` | Takes that request back when the user answered in the chat |
| `bb agent-browser open-sites --browser <id> [--without-port]` | Opens the sites to sign in to, in front of the user |
| `bb agent-browser restart --browser <id>` | Closes the browser and starts it for agents |

## What to know

- **Where sign-ins live:** `<data folder>/agent-browsers/<id>`, an ordinary Chrome profile. Removing the plugin leaves it.
  Chrome does not use the Keychain there, so its cookies are as safe as the disk is.
- **Who can use them:** any program that runs under your user can drive these browsers through ports 9333 and 9334, and
  read what you are signed in to. Sign in only to what agents need.
- **The live screen** goes through bb's own server: whoever can open your bb can use it. Before you let bb out of this
  machine, turn on "Require sign-in" in its settings.
- The work window is blue and the personal one green.
- Chrome's own account is off in these profiles, so a work account does not make them managed.
- Requests for help are kept in kv until «Готово», ×, or until the thread is archived.

## Develop

`scripts/test.sh agent-browsers`. `REAL_CHROME=1 npx vitest run test/real-chrome` runs the screen, a sign-in through
another window, a held button, a dialog and a restart on two hidden browsers with throwaway profiles.
