# bb-plugin-force-click

Press harder on a thread in the sidebar, until the trackpad clicks a second time: the thread's menu opens under the
mouse. It is the same menu as under ••• and on a right click. An ordinary click opens the thread as before.

Needs a Mac with a Force Touch trackpad that runs the bb server, and **Force Click** switched on in System Settings →
Trackpad. On other systems the plugin does nothing. On a Mac without such a trackpad it builds nothing and `bb plugin list`
says so: turn it off with `bb plugin disable force-click`.

<img src="screenshots/menu.png" width="420" alt="The menu of a thread">

## Set up

- **Xcode Command Line Tools** (`xcode-select --install`): the plugin builds its helper once, in its own folder.
- **Input Monitoring** for bb, in System Settings → Privacy & Security; add bb with **+** when it is not in the list. The
  plugin never asks for it by itself: `bb plugin list` says when it is missing. Then `bb plugin reload force-click`.
  macOS gives this permission to bb as a whole: everything bb starts, agents' commands too, could then listen to the
  keyboard. If that is too much, do without this plugin.

## How it works

Chromium does not tell a page how hard the trackpad is pressed. `helper.ts` holds a small Swift program that listens to
macOS gesture events and prints one word at the second click. The server passes the word to the open pages without any
data, and the page that holds a thread row down opens its menu (`press.ts`).

- The helper asks macOS for gesture events only: no keys, no typed text. It does not send, store or change anything, and it ends together with bb.
- A press on a button of the row, a drag and a press with Control held stay what they are.
- The release after a harder press neither opens the thread nor chooses an item.

bb's markup the plugin relies on, all in `press.ts`: `[data-sidebar-rename-row]` (rows and whole sections) and `a[data-sidebar-thread-id]`. When
bb changes it, a harder press is an ordinary click again.

## Develop

`scripts/test.sh force-click`. The tests build the real helper, but no program can press a trackpad: try the second
click by hand.
