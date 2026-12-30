# bb plugins

If `git config bb-plugins.private` prints a folder, read its `AGENTS.md` first: rules for this machine.

One repository of bb plugins: `plugins/<id>/`, each with its own package.json, tests and README.
`.bb/plugins.json` indexes them. The repository is public. Reply to the user in their language.

## Asked to install the plugins on this machine

1. Keep the clone at `~/.bb/bb-plugins`: bb runs the plugins from that folder, so a temporary clone breaks them.
2. Run `scripts/install.sh` (all) or `scripts/install.sh <id>…`. It fetches packages and installs into the running bb.
   Only somebody who commits here needs the git hooks: `scripts/install.sh --hooks`.
3. `bb plugin list` must show every plugin as `running`. Report the ones that are not, with their error.
4. Tell the user what needs setting up: `today` wants `gh` signed in, and its `standupProject` and `fixProjects`
   settings; `start-presets` wants its `config` setting; `force-click` wants a Force Touch trackpad and Input Monitoring
   for bb. Todos, notes and settings never come along.

A plugin already installed from another folder keeps its data when installed from here. Never `bb plugin remove`
first: that deletes its settings and files.

## Changing a plugin

- First read `docs/building-plugins.md`: what to reuse, and the rules for performance, motion, looks and phones.
- `scripts/test.sh <id>` type-checks and tests. Then `bb plugin reload <id>`, after checking the user is not in it.
- Before changing what a plugin stores, say what happens to the data and ask.
- Anything personal (project paths, repositories, commands, folder layouts, report names) is a plugin setting with a
  neutral default, never code. Test data is made up: `acme/mono`, `TASK-101`, `/Users/me`.
- An import from an `@get-bb/plugin-sdk/<subpath>` in a server entry needs the SDK in `dependencies`:
  the installer omits dev packages.
- A new plugin: add its folder, its line in `.bb/plugins.json` and in README.md, and a scene in `scripts/demo/shots.ts`.

## Nothing private gets in

- `.gitignore` is an allowlist. Do not use `git add -f`. A new kind of file is added to the list on purpose.
- `scripts/check.sh` runs before every commit and push, over the files and the whole history: allowlist, private
  words, commit e-mail and time zone, package registry, image approval, secrets. Fix what it reports. Never pass
  `--no-verify`. Commit with `TZ=UTC`.
- After editing `scripts/check.sh` run `scripts/check.test.sh`, then `scripts/install.sh --hooks`: git runs the copies.
- The list of private words and the user's settings live outside the repository, in the folder named by
  `git config bb-plugins.private`: `words.txt` (one regex per line) and `settings.json`. Without the list the check
  fails: ask the user for the words, do not create an empty file.
- A word list catches names. Habits it cannot catch: see "Safety" in `docs/building-plugins.md`.
- Commit and push only when the user asks.
- Review a stranger's pull request in a separate clone, never here: bb runs the plugins from this folder, and the
  branch may change the tests, the scripts and this file. Read the diff before running anything from it.

## Screenshots

Only from the demo bb, never from the user's: `scripts/demo/reshoot.sh` (all) or `scripts/demo/reshoot.sh <id>…`.
It runs these steps, stops the demo bb even when a step fails and lists the changed images:

```sh
scripts/demo/up.sh            # throwaway bb on :48886, made-up projects, stand-ins for claude and gh
sleep 60                      # the scripted Claude turn is dated over the next 45 seconds
node scripts/demo/shots.ts    # all, or the ids given; needs `npm i -g playwright`
scripts/demo/down.sh
```

`shots.ts` takes no frame while the page holds a private word. Still open every changed image at full size, then run
`scripts/approve-images.sh`; the check refuses an image whose hash is not recorded.

When a plugin's `.tsx` or `.css` changed in what is not pushed yet and its screenshots did not, the check prints a `!`
line with the `reshoot.sh` command. It is a reminder: retake when the change shows in the pictures.
