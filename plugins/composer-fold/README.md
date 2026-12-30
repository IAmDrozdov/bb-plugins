# bb-plugin-composer-fold

The message field of a chat is folded to one line until you are in it. The talk gets the room: about 64 px more, and a
draft of many lines takes one.

- **A chat opens folded, ready for typing.** The caret is in the field, as always in bb. The first key, a paste, dictated
  text or a click opens it.
- **It folds when you leave it**: a click in the talk, on a card, in a report or in another part of the window. A draft stays
  and shows in the line.
- **It stays open** while a menu of the field is open, while you record your voice and when you switch to another app.

A field that is one line high anyway, as `composer-lines` makes it, is left as it is. With more text it folds when you leave it.

It works in every chat on a computer, side chats too. On a phone and in a window as narrow as one bb folds the field by itself.
The New thread screen and the editor of a sent or queued message stay as they are. No settings: to get bb's behaviour back,
`bb plugin disable composer-fold`.

## How it works

bb has this one-line form and a button for it (the arrow in the corner of the field), and it notes when the user has left the
field, but uses that only in a narrow chat. `fold.ts` presses the button then. All motion is bb's.

- The fold waits 250 ms and for the mouse button to go up: the page moves by the height that is gone, and a click on
  something above the field would miss it.
- bb's button takes the caret away and clears the selection of the page. The plugin puts both back: text marked in the chat
  stays marked, and a field that opens folded keeps the caret for dictation apps.
- bb unfolds a field that gets the focus. Two such events are kept from it: of the plugin's own `focus()`, and of the browser
  when the user comes back from another app. A synthetic `focusin` unfolds a field that has the caret already.
- bb's voice input and other plugins write into the field without an event, so a change of its text opens it too.
- Folding takes bb's `+` away and moves the buttons beside it, so a field of one line, which would give no room, does not fold.
- A new field is folded in a `MutationObserver`, before the page is painted, so a chat does not open with a jump.

bb's markup the plugin relies on, all in `fold.ts`: `[data-follow-up-composer]`, `[data-promptbox]`, its attributes
`data-promptbox-compact`, `-collapsed` and `-voice-active`, the button "Collapse prompt box", `.ProseMirror`,
`[data-page-scroll-viewport]`, `[data-scroll-footer]`, `[data-inline-message-editor-frame]`. When bb changes it, the field is bb's own again.

## Develop

`scripts/test.sh composer-fold`. The tests use a copy of the markup; look at the motion in the demo bb.
