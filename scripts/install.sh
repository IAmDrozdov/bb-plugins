#!/usr/bin/env bash
# Installs plugins from this checkout into the running bb: all of them, or the ids given. --hooks: only the git hooks.
set -uo pipefail
cd "$(dirname "$0")/.."
root=$PWD
if hooks=$(git rev-parse --git-path hooks 2>/dev/null); then
  mkdir -p "$hooks"; for hook in pre-commit pre-push; do install -m 755 scripts/check.sh "$hooks/$hook"; done
fi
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
