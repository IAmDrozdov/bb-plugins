Answer an agent's questions in a form inside its reply, read a local HTML report without leaving the chat, and open the files it names.

## What you get

- A **questions form** wherever an agent writes a `questions` block: one group per question, the recommended
  option already selected, a free-text choice and a comment per question. Your picks are saved as you make
  them. **Reply** sends them to the thread as your message.
- A **report frame** wherever an agent writes `::report{file="…"}`: the HTML file shown in the reply, with
  Expand. Drag its edge to make it wider or narrower. A slide deck takes the
  whole height between the chat's header and the composer, so a slide needs no scrolling. Expand fills the window, over the sidebar and the chat; Collapse or Esc returns. The menu beside it opens
  the report in your browser or reloads it.

- **Videos on a TV**: a video in a report, in an HTML preview or in the side column has a button that plays it on a Chromecast or a
  TV with Google Cast, and a remote. It works from the desktop app and from a phone.

- **Links on file names**: a file an agent names in inline code opens in the side column, also by its bare name and from your
  report folders.

- **No list of messages** at the right edge of a chat: bb's own lies over a wide report and takes its clicks, so the plugin
  puts an empty one in its place. `bb settings ui set threadRail.outlineProvider __builtin__` brings bb's list back.

## How it works

Answers live in this plugin's own storage on the BB server, one record per form. A report is read from disk
only when it lies inside the folders named in the **Report folders** setting (`~/work-reports` by default)
and is shown in a sandboxed frame. Nothing leaves the machine, except a video you send to a TV yourself: while it plays, that TV
alone can read that one file over your local network.

## For agents

The bundled skill gives the `questions` block's JSON fields, the shape of the reply the user sends, and the
`::report` directive.
