# bb-plugin-composer-lines

The message field takes one line. It grows by a line when the text wraps or gets a line break, up to bb's own maximum,
and goes back the same way. Without the plugin bb keeps room for two to four lines from the start.

It works in every chat and on the New thread screen, on a computer and on the phone. To get bb's field back,
`bb plugin disable composer-lines`.

## The whole composer in one line

`bb plugin config composer-lines set oneLine true` (off by default) makes the whole block under a chat one line, 50 px
instead of 114.

- `+`, the microphone and Send stand at the end of the text, on its last line. Recording takes a line of its own.
- The "AI" button stands before them, where bb has the arrow that folds the field. It opens a panel with the model and its
  reasoning level, the permission mode (orange with Full Access), the limit and the context. A click there opens bb's own list, the
  choice counts from the next message. A press outside, Escape or the button closes the panel.
- The ring around "AI" is the plan's limit for the provider and the model of the chat: the fullest of its windows (five hours, a
  week, a week of one model), orange from 80 % and red from 95 %, as on bb's card of limits. The panel says which window it is
  and when it starts anew. A provider that reports no limits has no ring.
- The context is in the panel, and in the Info tab of the side panel beside the project, the folder and the branch that stood
  under the field.
- "AI" and `+` are there in a folded field too, in the same place, so no button moves when the field opens or folds. While the
  user types on a phone "AI" leaves its room to the text. A folded field narrower than 320 px has no `+`.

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
- Two reviews that end at the same moment reach the chat as «completed» without their text: bb joins such messages. The
  reports are then in the threads.
- Each review uses the plan of its own provider. The check marks are remembered on the device.

What goes away with the row under the field: the options a provider adds there. `⇧⌘M` still opens bb's own model list,
over the text. The arrow that folds the field is hidden; `composer-fold` folds it when the user leaves.

## How it works

bb gives the field a `min-height`: 68 px in a chat, up to 103 when nothing stands over the field, 80 on the New thread
screen. One line needs 38. A style of the plugin takes that minimum away; the height is then the height of the text.

`lines.ts` moves the height: 350 ms, at once with reduced motion. The text stands in its final place from the first frame
and only the edge of the field travels, so the caret never waits. While nothing changes its height the plugin does nothing.

- The start is a `MutationObserver` on the text, not a `ResizeObserver`: bb scrolls the chat for the new height in its
  own `ResizeObserver`, and a motion that starts after it makes the chat jump for one frame.
- bb's one-line form (phone, a low or narrow chat, the fold button) and bb's motion into it stay as they are.
- A placeholder longer than the line ends with "…".

bb's markup `lines.ts` relies on: `[data-promptbox]`, `[data-promptbox-compact]`, `[data-promptbox-editor-scroll]`,
`[data-promptbox-editor-content]`, `.ProseMirror`, `[data-scroll-footer]`. When bb changes it, the field is bb's own again.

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
- bb's model button and its fold button stay in the page, unseen: `⇧⌘M` opens the list from the first, `composer-fold`
  presses the second.

Markup it relies on: `[data-thread-window]`, `[data-app-composer-role="primary"]`, `[data-follow-up-composer]`,
`[data-follow-up-composer-footer]`, `[data-promptbox-main]`, `-input-region`, `-action-row`, `-standard-actions`, `-expanded-only`, `-voice-controls`,
`-voice-active`, `-collapsed`, the buttons "Prompt actions" and
"Start voice input", and bb's containers `promptbox`, `promptbox-shell` and `follow-up-composer`.

### A place for another plugin

A plugin with a control of its own in the composer can move it into the panel: `[data-composer-lines-slot="<thread id>"]` is an
empty place in the row «Подписка», and `composer-lines:slot` is sent on `window` when one comes or goes. The place is there
while the panel is closed too, and the row shows only when something is drawn in it. Draw into it with a portal, inside an
element with the plugin's own `data-bb-plugin` attributes, or its styles do not apply.

A plugin that runs the chat on another account than bb's own can also say the limits of that account: put the windows bb reports
for it (`label`, `usedPercent`, `resetsAt`, `kind`, `model`) as JSON into `data-composer-lines-limits` on an element in that place.
The ring shows them instead of what bb reads (`limits.ts`), `[]` shows none.

## Develop

`scripts/test.sh composer-lines`. The tests use a made-up layout; look at the motion in the demo bb.
