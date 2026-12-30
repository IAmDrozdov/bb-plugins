---
name: agent-browsers
description: Works in the user's two agent browsers, where they are signed in to work and personal sites. Use for any site that needs the user's account, and when a site there asks for a password, a code or a captcha.
---

# Agent browsers

Two Chrome browsers belong to agents. The user signed in there once.

| Browser    | Sites          | Tools                         |
| ---------- | -------------- | ----------------------------- |
| `work`     | work accounts  | MCP server `chrome-devtools`  |
| `personal` | private life   | MCP server `chrome-personal`  |

- Open your own tab (`new_page` with `background: true`), pass its `pageId`, and close it when you finish. Leave the
  tabs of other agents alone.
- Do not open a work site in `personal`, or a private one in `work`.
- `bb agent-browser status` says how both run and which account belongs to which site. `bb agent-browser restart --browser <id>` starts one again; sign-ins stay.

## The site signed out

1. If the page offers Google, click it and pick the account that `bb agent-browser status` names for this site: one
   browser can hold several. That needs no password.
2. Otherwise ask the user. Never type a password or a code yourself, and do not try to get past a captcha.

```sh
bb agent-browser ask --browser personal --url https://example.com/login --why 'Enter the password on example.com'
```

Leave the page open where the user has to act. The user gets a notification, does it on the browser's live screen in
bb, and presses **Done** («Готово» in Russian). After `ask` say in one line what you wait for and end your turn: a message comes to this thread
when they are done. Do not poll. If they answer in the chat instead, check the site and run
`bb agent-browser withdraw --browser <id>`: the request leaves their list.

A browser without a window may get "Verify you are human" from some sites. Do not try to get past it and do not change what
the browser says about itself: `ask` the user, or tell them that the setting `windows` gives this browser a window.

## The first sign-in

1. `bb agent-browser open-sites --browser <id>` opens the list from the plugin's settings as tabs of the live screen:
   Google, and the sites that have no Google button. Then `ask`.
2. When the user is done, open each of those sites and see that it is signed in.
3. Sign in to the other sites through Google yourself. When a site offers to create an account or asks Google for more
   than the name and the e-mail, stop and ask: the user's account there may belong to another address.

Add `--without-port` when a site refuses the browser: it starts as an ordinary Chrome window on the Mac that agents cannot use. `ask` works
then too, but the user has to be at the Mac. Run `restart` only after they are done: it closes that window.
