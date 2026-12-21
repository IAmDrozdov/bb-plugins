#!/usr/bin/env bash
# Retakes screenshots in a throwaway demo bb: all, or the ids given. Approving them is left to whoever looks at them.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); root=$(cd "$here/../.." && pwd)
cd "$root"
for id in "$@"; do [ -d "plugins/$id/screenshots" ] || { echo "plugins/$id has no screenshots" >&2; exit 1; }; done
[ -d "$(npm root -g)/playwright" ] || { echo "Needs Playwright: npm i -g playwright" >&2; exit 1; }

trap '"$here/down.sh"' EXIT
"$here/up.sh"
sleep 60 # the scripted Claude turn is dated over the next 45 seconds
node "$here/shots.ts" "$@"
"$here/down.sh"; trap - EXIT

changed=$(git ls-files -m -o --exclude-standard -- 'plugins/*/screenshots/*.png')
[ -n "$changed" ] || { echo "No screenshot changed."; exit 0; }
echo "Changed:"; echo "$changed" | sed 's/^/  /'
if [ -t 0 ] && [ -t 1 ] && command -v open >/dev/null; then
  echo "$changed" | xargs open
  read -r -p "Looked at every one at full size? Approve them [y/N] " answer
  case $answer in [yY]*) exec scripts/approve-images.sh ;; esac
fi
echo "Open every one at full size, then run scripts/approve-images.sh"
