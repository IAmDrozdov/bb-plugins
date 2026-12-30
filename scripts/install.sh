#!/usr/bin/env bash
# Installs plugins from this checkout into the running bb: all of them, or the ids given.
# --hooks: only copies the check into this repository's git hooks. Copies that are there already are renewed on every run,
# except from a second worktree: its branch may hold an older check.
set -uo pipefail
cd "$(dirname "$0")/.."
root=$PWD
hooks() {
  local dir hook file top
  # An unpacked archive inside another repository would get the hooks of that one.
  top=$(git rev-parse --show-toplevel 2>/dev/null) && [ "$top" -ef "$root" ] || {
    [ "${1:-}" != --hooks ] || { echo "This folder is not a git clone of its own. Nothing copied."; exit 1; }
    return 0
  }
  [ "${1:-}" = --hooks ] || [ "$(git rev-parse --git-dir)" -ef "$(git rev-parse --git-common-dir)" ] || return 0
  dir=$(git rev-parse --git-path hooks)
  if [ -n "$(git config core.hooksPath)" ]; then # a folder shared with other repositories
    [ "${1:-}" != --hooks ] || { echo "core.hooksPath is set, so the hooks belong to other repositories too. Nothing copied."; exit 1; }
    return 0
  fi
  local foreign=0
  for hook in pre-commit pre-push; do
    file=$dir/$hook
    if [ -e "$file" ]; then grep -q '^# Refuses to let private or stray content into git' "$file" || { echo "$file is not from here: left alone"; foreign=1; continue; }
    elif [ "${1:-}" != --hooks ]; then continue; fi
    mkdir -p "$dir"; install -m 755 scripts/check.sh "$file"
  done
  [ "${1:-}" != --hooks ] || [ $foreign = 0 ] || { echo "The check is not complete: add scripts/check.sh to those hooks yourself."; exit 1; }
}
hooks "${1:-}"
[ "${1:-}" != --hooks ] || exit 0
if [ $# -eq 0 ]; then set -- $(cd plugins && ls -d */ | tr -d /); fi
for tool in bb npm; do command -v $tool >/dev/null || { echo "$tool is not on PATH"; exit 1; }; done
failed=()
for id in "$@"; do
  echo "== $id"
  # bb builds a path install but does not fetch its packages.
  [ -d "plugins/$id/node_modules" ] || (cd "plugins/$id" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --silent) || { failed+=("$id"); continue; }
  bb plugin install "path:$root/plugins/$id" --yes || failed+=("$id")
done
# The demo bb (BB_DEMO=1) never gets the real settings.
settings=$(git config --path --get bb-plugins.private)/settings.json
if [ -f "$settings" ] && [ -z "${BB_DEMO:-}" ]; then
  echo "== settings"
  python3 -I - "$settings" "$@" <<'PY' || failed+=("settings")
import json, subprocess, sys
failed = False
for plugin, values in json.load(open(sys.argv[1], encoding="utf8")).items():
    if plugin not in sys.argv[2:]:
        continue
    for key, value in values.items():
        run = subprocess.run(["bb", "plugin", "config", plugin, "set", key, str(value)], capture_output=True, text=True)
        print(("ok    " if run.returncode == 0 else "FAIL  ") + f"{plugin}.{key}")
        failed |= run.returncode != 0
sys.exit(failed)
PY
fi
if [ ${#failed[@]} -gt 0 ]; then echo "Failed: ${failed[*]}"; exit 1; fi
echo "Installed: $*"
