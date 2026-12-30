# bb-plugin-reply-forms

A BB plugin that turns two things an agent writes in a reply into something the reader can use in place:

- a ` ```questions ` fenced block becomes a form: one group per question, the recommended option selected,
  answers saved as they are picked, and a **Reply** button that sends them to the thread;
- a `::report{file="…"}` directive becomes the local HTML report itself, in a sandboxed frame.

Options share a list with thin dividers. Single-choice questions show a checkmark next to the selection,
multiple-choice questions use checkboxes and recommendations stay labelled after the selection changes.
The report frame grows past the text column, up to 1100px or the room the chat has (bb's `experimental_WideBlock`).
Drag its left or right edge to set another width, from the text column to the whole chat: both edges move, and every report
takes that width, HTML previews too when `inline-vis-wide` is installed. The last 16px a side snap to the whole chat, and then
it fills the chat in every window. A double click on the edge brings the usual width back. The browser keeps it in
`localStorage` (`bb-chat-document-width`).
A page is 520px tall in the chat and scrolls inside. One with `<meta name="fit-height" content="">` in its head, a slide deck
for example, gets all the room between the chat's header and the composer instead, and lays itself out for it. Its script
writes the height it needs at full size into `content`, and the frame grows no taller. The frame follows the window. A long
draft in the composer does not squeeze it.
It shows one button, **Expand**. The **•••** menu holds **Open in browser** and **Reload**, and the Save and
Narrate items of `inline-vis-wide` when that plugin is installed.

A page loads when its chat is on the screen: in a chat bb keeps hidden it would measure itself as empty.
For the same reason a `content` under 160 is not believed, and the page gets all the room.

bb's list of messages, the column of dashes at the right edge of a chat, lies over a wide document and takes its clicks, so
the plugin puts an empty one in its place. To get bb's list back: `bb settings ui set threadRail.outlineProvider __builtin__`.

The footer summarizes selected options before sending. Free text and notes stay in their fields.

Files:

- `server.ts` — the backend: saved form answers in `bb.storage.kv`, and `report_read`, which reads an HTML
  file only from the folders the **Report folders** setting allows. `GET /report?file=…` gives the same file to the
  browser as a page of its own; a CSP sandbox keeps its scripts away from bb.
- `app.tsx` — registers the code-fence renderer, the message directive and the empty list of messages.
- `components/questions-fence.tsx`, `components/report-directive.tsx` — the two views.
- `lib/frame-menu.ts`, `lib/frame-menu.css` — the ••• menu, the same files as in `inline-vis-wide`.
- `lib/frame-width.ts`, `lib/frame-width.css` — the grips on the edges, the same files as in `inline-vis-wide`.
- `lib/chat-room.ts` — how much height the chat has for a document. It relies on bb's `data-page-scroll-viewport` and
  `data-promptbox`; without them the document gets the window's height less a usual composer.
- `lib/questions.ts` — the block's schema, the saved state and the reply text.
- `lib/composer-send.ts` — sends the reply through the thread's composer: it waits until the composer has
  rendered the text, because bb refuses a submit it checks against the empty one.
- `lib/*.test.ts` and `server.test.ts` run with `npm test`.
- `skills/reply-forms/SKILL.md` — tells agents how to write the block and the directive. BB imports it into
  agent threads automatically.
- `PLUGIN_OVERVIEW.md` — the store listing text. See [Store listing](#store-listing).

Try it: install the plugin, then ask an agent in any thread to "ask me two questions with the questions block".

## UI components

`components/ui/` is vendored source you own (the shadcn model): edit the
files freely — they never update out from under you. Add more from the BB
component registry (the full shadcn set, version-matched to your BB install
via the pinned ref in `components.json`):

```
npx shadcn add @bb/select @bb/table
```

Run `npm install` once before `bb plugin build` — the vendored components'
npm deps bundle into your dist. React, and BB-shimmed packages like the
radix portal primitives and `sonner` (`import { toast } from "sonner"`
reaches BB's own toaster), are provided by the BB app at runtime and never
bundled. Every shimmed package is declared in `devDependencies` at the
host's version so those imports typecheck; keep them there (never in
`dependencies`, which would bundle a second copy), and `bb plugin types`
repins declared packages alongside the SDK; unused packages may be removed. Ship `dist/` (npm tarball or committed for
git installs) so people installing your plugin never need npm.

## Manifest

`package.json` is the plugin manifest. Notable fields:

- `bb.server` — backend entry (required).
- `bb.app` — frontend entry. Delete it, `app.tsx`, `components/`,
  `hooks/`, and `lib/` for a headless plugin.
- `bb.skills` — skill roots; omitted here, so BB reads `skills/`. Each
  directory with a `SKILL.md` is one skill, named after the directory.
- `bb.name` and `bb.description` — required human-facing identity.
- `keywords` and `bbMarketplace` — the public marketplace listing; see
  [Publish](#publish). BB ignores both when it loads the plugin.
- `bb.branding` — required; declare `icon` as a BB icon name or a
  plugin-relative compact SVG, or declare `logo.light` (with optional
  `logo.dark`). Logo assets must be relative `.svg`, `.png`, or
  `.webp` files.
- `engines.bb` — supported bb app version range.
- `engines.bbPluginSdk` — the lowest plugin SDK you need (scaffold:
  `>=0.6.216`). BB reads this as a floor, not a ceiling: a later
  SDK in the same major still loads your plugin.
- `dependencies` — every package your source imports that BB does not provide.
  `bb plugin build` inlines them into `dist/`, and git installs resolve this
  list alone, so a build-required package here rather than in
  `devDependencies` is what keeps your plugin installable. `devDependencies`
  is for types and tooling only (BB shims React, the portal primitives, and
  `@get-bb/plugin-sdk` at runtime — never bundle them).

Run `bb plugin build` before publishing git/npm installs. It writes
`dist/server.js` + `server.meta.json` and `app.js` / `app.css` /
`app.meta.json`. Each `*.meta.json` stamps SDK major/version,
`artifactFormatVersion`, `pluginId`, `pluginVersion`, and
`builtWith` so managed installs can verify the artifacts. `app.meta.json`
also lists `runtimeSlots`, the shimmed host modules the bundle imports.

## Store listing

Two texts describe the plugin in the store. `bb.description` in package.json
is the one-sentence hook on every browse card and the lead paragraph on the
detail page; keep it under about 140 characters. `PLUGIN_OVERVIEW.md` is the
same claim at length, shown in an Overview section under that paragraph.
Rewrite the scaffold's copy for your plugin, and update it whenever
`bb.description` changes, so the two never disagree.

The public marketplace reads this file from your release. Keep it under 4000
characters (aim for 700 to 1800) and use headings, paragraphs, emphasis, code,
blockquotes, lists, thematic breaks, and absolute https links only — raw HTML,
images, tables, footnotes, and task lists are rejected. Do not open with a
`#` title or repeat `bb.description` verbatim; the page shows both
directly above.

## Publish

Listing on the public marketplace is self-service, and listings are not
reviewed by BB:

1. Set `bbMarketplace.category` in package.json to a marketplace category
   (`bb plugin publish --check` lists them). It is optional but
   recommended: without one, people browsing by category miss the plugin.
   Optionally add
   `secondaryCategories` (up to 3) and `screenshots` (up to 6 relative
   PNG, JPEG, or WebP paths, at least 1200 px wide and at most 2 MiB each).
   Other `keywords` become search tags.
2. Run `bb plugin publish --check`. It checks everything the marketplace
   checks and prints the exact next steps. It never pushes or publishes.
3. GitHub: give the public repository the `bb-plugin` topic, then push a
   release tag such as `v0.1.0` (the `v` is required). npm: keep
   `bb-plugin` in `keywords` and run `npm publish`.

The listing appears within about 30 minutes. To update it, release a new
version the same way.

## Install

From this directory (`bb plugin new` already ran the install; a fresh clone
needs it):

```
npm install
bb plugin install .
```

After editing sources, reload:

```
bb plugin reload reply-forms
```

Or let `bb plugin dev` rebuild and reload on every save.

## Configure

```
bb plugin config reply-forms
bb plugin config reply-forms set showDone false
bb plugin reload reply-forms
```

## Types & API reference

The plugin API ships as the npm package `@get-bb/plugin-sdk`, pinned to an
exact version in `devDependencies` (`0.6.216` — the SDK of the BB
that scaffolded this plugin). After `npm install`, the full surface is on disk
at:

```
node_modules/@get-bb/plugin-sdk/bundled-types/bb-plugin-sdk.d.ts      # backend
node_modules/@get-bb/plugin-sdk/bundled-types/bb-plugin-sdk-app.d.ts  # frontend
```

Your editor and `tsc` resolve `@get-bb/plugin-sdk` there through ordinary node
resolution — no path mapping. These are readable declarations: open them for an
exact signature.

The SDK surface grows with every BB release, so the pin has to track the BB you
actually run:

```
bb plugin types          # sync this plugin's SDK surface to the running BB
bb plugin types --check  # CI: fail when it does not match
```

Ask BB to write plugins for you: the `bb-plugin-authoring` skill documents
the whole surface with examples.

Confused by the API, or need something the types don't explain? Clone the BB
repo and read the source: <https://github.com/get-bb/bb>.
