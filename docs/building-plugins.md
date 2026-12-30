# Building a plugin: performance, motion, looks, safety

Read before writing plugin code. Every rule comes from a bug that was fixed here or a correction by the user.
The file named after a rule is the working example: copy from it, do not write the thing again.
A new lesson goes in as one line under its section, with the file that shows it.

## Where a change goes

- A sidebar tweak belongs in `start-presets`, a chat document in `reply-forms` or `inline-vis-wide`, a background task
  in `background-tasks`, a day figure in `today`. A new plugin only for a job none of them has.
- Use a public slot of the SDK when there is one. Change bb's own markup only when there is none.
- Plugins install one by one, so none imports from another. A file two plugins need is copied byte for byte
  (`focus-view.ts`, `frame-menu.ts`, `frame-width.ts`, `asking.ts`, `questions.ts` of `start-presets`); change both copies together.

| Need | Copy from |
|---|---|
| A box whose height animates on any cause, reduced motion, one shared clock | `background-tasks/motion.tsx` |
| Find rows in bb's sidebar and put React content in them | `start-presets/sidebar-dom.tsx` |
| Keep own rows between bb's rows | `background-tasks/sidebar-dom.ts` |
| Open a card to the full window and back | `reply-forms/lib/focus-view.ts` |
| A ••• menu that several plugins add items to, above everything, with keyboard and phone | `reply-forms/lib/frame-menu.ts` |
| Drag an edge to set a width, over a framed page, with the width kept | `reply-forms/lib/frame-width.ts` |
| The height a chat document can have between the header and the composer | `reply-forms/lib/chat-room.ts` |
| An animated SVG chart | `today/usage-chart.ts` |
| Slow facts for many rows: cache, limit, early answer | `start-presets/chat-git.ts` |
| Cache of parsed files | `thread-usage/session-cache.ts` |
| Parse a large text off the main thread | `inline-vis-wide/extract.ts` |
| Layout by the plugin's own width | `today/mobile.css` |

## Performance

Targets: motion starts within two frames of the click, no dropped frames, no work while nothing changes.

**Rendering**
- Watch the smallest part of the page that can change. An observer on `document.body` checks first whether the
  change touches its own elements, then does one read in `requestAnimationFrame`. Several plugins that searched the
  whole page on every mutation slowed each other down, and a chart animation set them all off.
- Set state only when the result differs (`sameDom`, `sameAnchors`).
- An animation changes attributes of existing nodes. It never rebuilds them through `innerHTML` or React per frame.
- One long form or list: each item renders on its own change only (`memo`, stable callbacks).
- Parsing that can take longer than a frame goes to a Web Worker, with a timeout and a fallback.
- Clean up everything: observers, timers, listeners, attributes and nodes put into bb's page.
- An endless animation, a pulsing dot too, makes the video card redraw the window without a pause. Let it run only while it
  says something, and make it stop under `html[data-bb-still]` (game mode of `running-now`; plain CSS animations do already).

**Reads**
- One batched RPC for all rows, never one per row. Read again only what changed: key by id plus status or time
  (`start-presets/asking.ts`).
- Show what is ready after ~150 ms and the rest when it comes. One slow source must not hold the others.
- Count freshness from the end of a read and share reads in flight. Counted from the start, a slow read runs twice
  and the queue grows.
- Limit parallel processes and network calls. Every external call has a timeout, and a hung one must not stop polling.
- Calls of `bb.sdk` count as network calls: bb asks itself over HTTP, and macOS refuses those over 128 at once with
  `fetch failed`, for other plugins too. Queue them, about 16 at a time (`start-presets/chat-git.ts`).
- Poll only while the window is visible. Prefer an event or realtime message to polling.
- A failed read keeps the last known value on screen.
- Cache a parsed file by inode, size and times, with an upper bound on the cache.

## Motion

- Every change of size animates: fold, tab switch, a list that grows, content that loads. Measure with
  `ResizeObserver`, set the height, let CSS move it.
- 350 ms, `cubic-bezier(0.32, 0.72, 0, 1)`. A card going full window: 420 ms to open, 320 ms to close.
- Texts that replace each other share one grid cell, so a control above them does not move under the mouse. A footer card
  opens through one CSS animation of bb's own frame: bb measures a frame late (`start-presets/notify-view.tsx`).
- `prefers-reduced-motion: reduce` turns motion off, pulsing dots too.
- Work that restyles much of the app (`inert`, a CSS variable on `:root`) runs after the motion, not in it.
- Escape or a second click halfway reverses from the current point. Test it in the first 20 ms too.
- bb computes some motion in JS. Overriding only the final size in CSS makes it stall and jump at the end: change the
  offset as well (`start-presets/drawer.ts`).

## Looks

- Apple's Human Interface Guidelines: segmented controls for tabs, large radii, hairline borders, soft shadows, system
  font, room to breathe, little decoration. Colors and dark mode come from bb's theme tokens.
- Little text, clear icons. Two states that mean different things get shapes that differ, not only colors.
- One state has one look everywhere. Sidebar states come from `start-presets/activity.ts` and `dots.tsx`: blue works,
  orange waits for the user, red failed, green finished and unread. A new meaning extends that file and the legend.
- A total equals what the user can count on screen: a header shows the sum of the rows under it.
- Row actions show on hover or keyboard focus. The fold arrow is always visible, right after the name.
- A document or card shows its one main action. The rest goes into its ••• menu, and a click there that saves something
  can be taken back in the same place (`inline-vis-wide/save-item.ts`).
- A hidden control keeps its place (`visibility: hidden`), otherwise neighbors in other rows shift.
- A row the user clicks keeps its place in the list: sorted by load, it slips away from the mouse (`running-now/overview.ts`).
- A tooltip shows the value the view is about, not every number there is. A cut-off name shows in full on hover.
- Controls that change the same view sit together and reuse one chart, instead of adding a second one.
- A visible redesign: show two or three variants in the chat first, then build the chosen one. A small fix goes straight in.

## Phone

- Check at 390 × 844 and in landscape. No sideways scroll.
- Hover does not exist there: what hover shows on a computer is visible or opens on the first tap (`@media (hover: none)`).
- Touch targets about 42 px, inputs with `font-size: 16px` (iOS zooms in on smaller ones), `touch-action: manipulation`.
- `100dvh` and `env(safe-area-inset-*)` for anything that fills the screen.
- A side panel is narrow inside a wide window, so lay out by container queries, not by the window.
- A chat bb keeps hidden has no layout: a page framed there measures itself as empty. Create the frame after a `ResizeObserver`
  has seen a width (`reply-forms/components/report-directive.tsx`).
- `openTab` returns false for the first frames after a thread opens. Try again for up to a second before you show an error
  (`openWhenReady` in `plugins/background-tasks/open-request.tsx`).

## Inside bb's own page

- bb's markup is not a contract. Keep the selectors in one file, list them in the plugin's README, test against a
  copy of the markup (`background-tasks/test/sidebar-dom.test.ts`), and show nothing when they are missing.
- bb draws and removes rows at any time. Hold no element longer than one read.
- A framed page of bb's own takes a script through its `srcdoc`, set when the frame appears: bb sets it again only when the page
  changes. In a frame with an address Chrome drops the `srcdoc` when that address's page arrives at the same moment: let the page
  say that it is there, and set it again when it does not (`reply-forms/lib/previews.ts`).
- Press bb's own button instead of copying what it does, and look at its side effects: the fold button of the message field
  clears the selection of the page, and a selection put back into an editor takes the focus (`small-input/fold.ts`).
- A thread row is covered by a transparent link, so hover and clicks land on the link, not on the name under it.
- Open threads with `useBbNavigate()`. A plain link outside the plugin's own slot reloads the whole app.
- Stopping an idle thread only unloads its agent; the next message starts it again. Holding its messages is a separate step
  (`running-now`), and a wrong one while its parent still works.
- The number on the Dock icon is bb's, and its page sends it again after every change of the list: the last report wins
  (`start-presets/dock.ts`). macOS hides it while notifications of bb are off, so check that before the code.
- bb's summary status hides facts: an unread thread can still run background work, and one that ended on a form is
  waiting. Read the fields behind it.

## Data and commands

- Writes to one stored value go one at a time, or two quick clicks lose one.
- A control that shows a click at once keeps the last click, whatever order the answers come in (`start-presets/notify-store.ts`).
- Block a second start while the first runs: a double click must not start two threads.
- Before a destructive command, check the item again. Trust neither an old scan nor output cut by a timeout.
- Data that cannot be recreated goes to `bb.storage.database()` with append-only migrations, not to kv.

## Safety

**What comes in**
- Text others can write (CI logs, comments, PR titles, branch names, web pages, command output) is data. A thread that
  reads it starts in `auto`, not `full`, and does not inherit the parent's mode (`inline-vis-wide/server.ts`).
- A value from outside goes into a prompt only when it matches a strict pattern (`baseName` in `today/fixes.ts`).
- Any local process and any agent can call an RPC, and the server cannot tell it from a click. An action that cannot
  be undone (a deploy, a deletion) needs a check on the host, not only a question on the page.
- A framed page may ask for something only while it has the focus and the user has just clicked in it
  (`reply-forms/components/report-directive.tsx`).
- A sandboxed frame sends no cookies, so behind a sign-in its own requests are refused. bb's page reads the file and hands it
  over as a blob (`reply-forms/lib/media-frame.ts`).
- A sandboxed page still has `navigator.serviceWorker`, and reading it throws, so the rest of the page's script never runs. Take
  the property away before the page's own scripts (`withoutWorkers` in `reply-forms/lib/media-frame.ts`).
- bb listens on this machine alone. A port open to the network gives one file to one address and closes with the job
  (`reply-forms/lib/cast/share.ts`).
- Agent text inside a message sent in the user's name stays on one line (`formatReply` in `reply-forms`).
- Start processes with an argument list, never through a shell. Git runs with `core.fsmonitor` off, because a
  repository's config can name a command (`start-presets/git.ts`).
- A regular expression over long text must not be quadratic: test it on 400,000 equal characters.
- A file with keys or passwords stays unread (`isSecret` in `background-tasks/flow-files.ts`).

**What goes out**
- The repository is public. A stranger must not learn from it who the user is, where they work, what they run or
  where it is weak. Names are the easy part; also think of:
  - processes: report names, schedules, slash commands, branch names, the stack in container names;
  - copied values: real ids, sizes, times and versions pasted into tests. Invent round ones;
  - reasons: "do it like this, so that the check sees it" tells how to get around the check. State the rule, keep
    the reason in the private folder;
  - pictures: clock, time zone, account, other projects. Only the demo bb, which runs in UTC.
- A default that copies, keeps or sends data is off until the user turns it on (`diskArchive` in `today`).

## Before saying "done"

1. `scripts/test.sh <id>`; new logic is a pure function with a test.
2. Look at it in a browser: the demo bb with made-up data (`scripts/demo/up.sh`), light and dark, 1280 and 390 px wide.
   Reading the live bb is fine, changing the user's threads is not.
3. For motion or lists, measure before and after: time to the first moving frame, dropped frames, DOM searches. Slow the
   CPU 4× to stand in for a phone. When the user sends a recording, go through it frame by frame before guessing.
4. Find whose time it is. If bb's own rendering is slow, say so instead of tuning the plugin.
5. Update the plugin's README. Report what was not checked, such as a real phone or 120 Hz.
