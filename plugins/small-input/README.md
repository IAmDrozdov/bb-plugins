# bb-plugin-small-input

A small message field. It takes one line, grows with the text, folds while you read, and on request puts the whole
composer of a chat into that line.

<img src="screenshots/lines.png" width="760" alt="The message field with one line of text and with three">

- **As tall as its text.** The field grows by a line when the text wraps or gets a line break, up to bb's own maximum, and goes
  back the same way. Without the plugin bb keeps room for two to four lines from the start. In every chat and on the New thread
  screen, on a computer and on the phone.
- **Folded until you are in it.** The field folds when you leave it: a click in the talk, on a card, in a report or in another
  part of the window. A draft stays and shows in the line. A chat opens folded, with the caret in the field: a key, a paste,
  dictated text or a click opens it. It stays open while a menu of the field is open, while you record your voice and when you
  switch to another app. In every chat on a computer, side chats too; on a phone and in a narrow window bb folds the field by
  itself. The New thread screen and the editor of a sent or queued message do not fold.
- **The whole composer in one line**, off by default: see below.

The panel and its messages are in English, or in Russian with `bb plugin config small-input set language ru`.

To get bb's field back, `bb plugin disable small-input`.

## The whole composer in one line

`bb plugin config small-input set oneLine true` (off by default) makes the whole block under a chat one line, 50 px
instead of 114:

<img src="screenshots/one-line.png" width="760" alt="A chat with its composer in one line and the panel of the AI button open">

- `+`, the microphone and Send stand at the end of the text, on its last line. Recording takes a line of its own.
- The "AI" button stands before them, where bb has the arrow that folds the field. It opens a panel with the model and its
  reasoning level, the permission mode (orange with Full Access), the limit and the context. A click there opens bb's own list, the
  choice counts from the next message. A press outside, Escape or the button closes the panel.
- The ring around "AI" is the plan's limit for the provider and the model of the chat: the fullest of its windows (five hours, a
  week, a week of one model), orange from 80% and red from 95%, as on bb's card of limits. The panel says which window it is
  and when it starts anew. A provider that reports no limits has no ring.
- The context is in the panel, and in the Info tab of the side panel beside the project, the folder and the branch that stood
  under the field.
- A field with one line of text has nothing to give here, so only a longer draft folds. "AI" and `+` are there in a folded
  field too, in the same place, so no button moves when the field opens or folds. While the user types on a phone "AI" leaves
  its room to the text. A folded field narrower than 320 px has no `+`.

The New thread screen and the chats inside the side panel stay as they are.

### Review by other models

The setting `reviewers` adds a row to the panel: a list of the models and a button. The button starts a child thread for each
model with a check mark, in the folder of the chat. The reviewer reads the chat and the work and changes nothing; its report comes
back to the chat, whose agent checks the findings and tells you which ones hold. While a review runs, the row says so and
its line in the list opens the thread.

```json
[
  { "provider": "codex", "model": "gpt-6-sol", "level": "xhigh", "name": "GPT-6-Sol" },
  { "provider": "claude-code", "model": "claude-opus-5-6", "level": "high", "permissionMode": "auto" }
]
```

- `provider`, `model` and `level` are the ids from `bb provider list` and `bb provider models <provider>`. `name` is what the panel
  shows, the model's id without it. An empty setting (the default) leaves the row out.
- `permissionMode` is `accept-edits`, `auto` or `full`. Without it a reviewer gets `auto`, or `accept-edits` when its provider has no
  `auto`: a chat can hold text from anywhere, so nothing gives a reviewer full access but the setting. In `accept-edits` it may
  stop and wait until you allow a command.
- That a reviewer changes nothing is an instruction in its prompt (`reviews.ts`), not a lock: bb has no read-only mode.
- Two reviews that end at the same moment reach the chat as "completed" without their text: bb joins such messages. The
  reports are then in the threads.
- Each review uses the plan of its own provider. The check marks are remembered on the device.

What goes away with the row under the field: the options a provider adds there. `⇧⌘M` still opens bb's own model list,
over the text. The arrow that folds the field is hidden: the field folds when you leave it.

## How it works

### The height: `lines.ts`

bb gives the field a `min-height`: 68 px in a chat, up to 103 when nothing stands over the field, 80 on the New thread
screen. One line needs 38. A style of the plugin takes that minimum away; the height is then the height of the text.

The height moves in 350 ms, at once with reduced motion. The text stands in its final place from the first frame
and only the edge of the field travels, so the caret never waits. While nothing changes its height the plugin does nothing.

- The start is a `MutationObserver` on the text, not a `ResizeObserver`: bb scrolls the chat for the new height in its
  own `ResizeObserver`, and a motion that starts after it makes the chat jump for one frame.
- bb's one-line form (phone, a low or narrow chat, the fold button) and bb's motion into it stay as they are.
- A placeholder longer than the line ends with "…".

bb's markup it relies on: `[data-promptbox]`, `[data-promptbox-compact]`, `[data-promptbox-editor-scroll]`,
`[data-promptbox-editor-content]`, `.ProseMirror`, `[data-scroll-footer]`. When bb changes it, the field is bb's own again.

### The fold: `fold.ts`

bb has a one-line form and a button for it (the arrow in the corner of the field), and it notes when the user has left the
field, but uses that only in a narrow chat. `fold.ts` presses the button then. All motion is bb's.

- The fold waits 250 ms and for the mouse button to go up: the page moves by the height that is gone, and a click on
  something above the field would miss it.
- bb's button takes the caret away and clears the selection of the page. The plugin puts both back: text marked in the chat
  stays marked, and a field that opens folded keeps the caret for dictation apps.
- bb unfolds a field that gets the focus. Two such events are kept from it: of the plugin's own `focus()`, and of the browser
  when the user comes back from another app. A synthetic `focusin` unfolds a field that has the caret already.
- bb's voice input and other plugins write into the field without an event, so a change of its text opens it too.
- With `oneLine` on, a field with one line of text is as low as bb's fold. It does not fold: that would give no room, only take
  bb's `+` away and move the buttons beside it.
- A new field is folded in a `MutationObserver`, before the page is painted, so a chat does not open with a jump.

Markup it relies on: `[data-follow-up-composer]`, `[data-promptbox]`, its attributes `data-promptbox-compact`, `-collapsed` and
`-voice-active`, the button "Collapse prompt box", `.ProseMirror`, `[data-page-scroll-viewport]`, `[data-scroll-footer]`,
`[data-inline-message-editor-frame]`.

### The one line: `one-line.ts`, `ai-button.tsx`, `review.tsx`

The one line is a style (`one-line.ts`) over bb's own buttons: a grid with the text, the two groups of buttons, a row for
the attachments above and one for the recording below. A composer narrower than 320 px keeps its buttons in a second row.
`ai-button.tsx` draws the button and bb's pickers for the chat's composer in two boxes it keeps in bb's composer, `review.tsx`
the row with the reviewers. A running review is a child thread with the plugin's metadata, so nothing about it is stored elsewhere.

- The style holds only while a composer has the button (`data-composer-one-line` on `<html>`): when bb changes the row of
  buttons, the whole composer is bb's own again, and no control is lost.
- The panel stands inside bb's composer and the button says `aria-expanded`, so bb does not fold the field while the panel or
  a list over it is open. When it closes, a `focusout` on the text makes bb look where the focus is now.
- The pickers report a value of their own when their list loads. It is passed on only after the user touched the picker.
- In a narrow chat bb shortens its pickers by the width of the container `promptbox-shell`. In the panel each picker has a wide
  container of that name around it, so the reasoning level stays.
- bb has no `+` in its one-line form. The plugin draws one there. A click opens the field by a `focusin` on bb's form, which
  brings no keyboard on a phone, and then presses bb's own `+`.
- bb animates the padding of its microphone when the field opens, which pushed the buttons before it. That is off here.
- bb's model button and its fold button stay in the page, unseen: `⇧⌘M` opens the list from the first, `fold.ts`
  presses the second.

Markup it relies on: `[data-thread-window]`, `[data-app-composer-role="primary"]`, `[data-follow-up-composer]`,
`[data-follow-up-composer-footer]`, `[data-promptbox-main]`, `-input-region`, `-action-row`, `-standard-actions`, `-expanded-only`, `-voice-controls`,
`-voice-active`, `-collapsed`, the buttons "Prompt actions" and
"Start voice input", and bb's containers `promptbox`, `promptbox-shell` and `follow-up-composer`.

### A place for another plugin

A plugin with a control of its own in the composer can move it into the panel: `[data-small-input-slot="<thread id>"]` is an
empty place in the row "Subscription", and `small-input:slot` is sent on `window` when one comes or goes. The place is there
while the panel is closed too, and the row shows only when something is drawn in it. Draw into it with a portal, inside an
element with the plugin's own `data-bb-plugin` attributes, or its styles do not apply.

The control may say limits of its own for the ring: windows in the shape bb reports them (`label`, `usedPercent`, `resetsAt`,
`kind`, `model`) as JSON in `data-small-input-limits` on an element in that place. The ring then shows them instead of what bb
reads (`limits.ts`), `[]` shows none.

## Develop

`scripts/test.sh small-input`. The tests use a made-up layout and copies of bb's markup; look at the motion in the demo bb.
