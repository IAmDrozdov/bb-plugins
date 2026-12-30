---
name: reply-forms
description: Ask the user several questions as an interactive form inside the reply (a `questions` fenced block) and show a local HTML report inline (the `::report` directive). Use when a reply asks the user to choose between options or to answer more than one question (a decision round, a grilling round, a questionnaire), or when a reply points at an HTML report under ~/work-reports.
---

# Reply forms

## Questions as a form

Write one fenced block whose language is `questions`, at the end of the reply. Its body is JSON. The user sees
a form with one group per question, picks answers, and presses Reply. The answers arrive as their next message.

````text
```questions
{
  "title": "Cache design, round 1",
  "questions": [
    {
      "id": "Q1",
      "title": "Where the cache lives",
      "body": "Decides whether a second machine can reuse a run. Today every run starts cold.",
      "options": [
        { "id": "A", "label": "Files in the run folder", "detail": "No new store. One machine only.", "recommended": true },
        { "id": "B", "label": "SQLite beside the repo", "detail": "Shared between runs. One more file to back up." }
      ]
    },
    { "id": "Q2", "title": "Anything this round missed?" }
  ]
}
```
````

| Field | Meaning |
| --- | --- |
| `title` | Names the round. It heads the form and the user's reply. |
| `intro` | Optional Markdown shown under the title. |
| `locale` | `"ru"` or `"en"` for the form's own labels. Omit it to follow the user's interface language. |
| `questions[].id` | Short and unique: `Q1`, `Q2`. The reply names each answer by it. |
| `questions[].title` | The question in one line. Plain text; backticks mark code. |
| `questions[].body` | Optional Markdown: why the question matters and what the answer changes. |
| `questions[].options[]` | `id` (`A`, `B`), `label`, optional `detail` (the consequence of choosing it), optional `recommended`. |
| `questions[].multi` | `true` lets the user pick several options. |
| `questions[].allowOther` | `false` removes the free-text "Other" choice. It is on by default. |
| `questions[].optional` | `true` lets the user send the form without an answer. A question with no `options` is optional by default; set `false` when you cannot go on without it. |

- The block is the last thing in the reply. Everything the user needs in order to answer comes before it:
  findings, evidence, what you will record without asking, and the `::report` directive when there is a page.
  Write nothing after the block, so the reply ends on the Reply button.
- A question with no `options` is a free-text question. It may stay empty, and the form marks it as optional.
- Mark a question with `options` as optional when the work goes on without its answer. Every other question holds
  the form until it is answered.
- Put the recommended option first and mark it `"recommended": true`. The form starts with it selected, so a user
  who agrees with every recommendation only presses Reply.
- Each question appears once, in the block. Do not repeat the questions in prose.
- Limits: 12 questions, 8 options per question. The JSON must be strict: double quotes, no comments, no trailing
  commas. Close the fence. An invalid block shows as a code block with the error above it.

The user's reply is an ordinary user message in this shape:

```text
Answers: Cache design, round 1

Q1. Where the cache lives: A. Files in the run folder
  Comment: only if the folder is outside git
Q2. Anything this round missed?: the eviction rule

General comment: …
```

`other: <text>` after a question means the user wrote their own option. Read the reply as the user's answer.
`(no answer)` means the user skipped an optional question: go on without it and do not ask again.
With a Russian form the same labels read `Ответы`, `свой вариант`, `Комментарий`, `Общий комментарий` and
`(без ответа)`.

## A local HTML report shown in the reply

After the file exists, write this directive on its own line, outside any code fence:

```text
::report{file="/Users/me/work-reports/project/2026-01-15-summary.html"}
```

- `file` is an absolute path or starts with `~/`. It must end in `.html` or `.htm` and lie inside a folder
  the plugin's "Report folders" setting allows. The default is `~/work-reports`. Any other path shows an error
  card with the allowed folders.
- A page over 5 MB is not shown in the chat: the reader gets the reason and a button that opens it in the browser.
- In a reply that also asks questions, the directive goes above the `questions` block: the page is what the user
  reads before answering.
- `height` is optional: the frame's height in pixels before the reader expands it, 160 to 2000, default 520.
- A page that lays itself out for the height it is given, such as a slide deck, has `<meta name="fit-height" content="">` in
  its head. Its frame then takes all the room between the chat's header and the composer, about 600 pixels on a laptop, and
  ignores `height`. The page's script writes into `content` the height at which nothing has to shrink, and the frame gets no
  taller than that. Make the directive the last line of the reply, or the text after it pushes the top of the page out of sight.
- The frame is wider than the message text, up to 1100 pixels when the chat pane has the room, and the reader can drag its edge to another width. Expand fills the whole window; Collapse returns it to the reply.
- The reader already sees the page, so do not also describe it or add a link to the same file.
- The page runs in a sandboxed frame: its scripts and forms work, and it cannot reach bb, storage or pop-ups.
- A video goes into the report as a file, not as `data:`: put it in the report's folder or under it and write a relative address,
  `<video controls playsinline preload="metadata" poster="demo/1.jpg" src="demo/1.mp4"></video>`. It plays in the frame, and the
  reader can send it to a TV with the button on it. H.264 in mp4 plays everywhere; mov and webm work too.
- A file in the workspace or in thread storage belongs to `::inline-vis`, not to this directive.

## File names in a reply

Name a file in inline code, `total.ts:12` or `2026-01-15-summary.html`: it becomes a link that opens in the side column. bb looks in the
thread's folder, its storage and the report folders. When several files share a name, write enough of the path to tell them
apart; a file elsewhere needs its whole path.
