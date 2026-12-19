#!/usr/bin/env bash
# Installs, type-checks and tests plugins: all of them, or the ids given.
set -uo pipefail
cd "$(dirname "$0")/../plugins"
[ $# -gt 0 ] || set -- */
failed=()
for dir in "$@"; do
  id=${dir%/}; log=$(mktemp)
  if (cd "$id" && npm ci --ignore-scripts --no-audit --no-fund && npm run typecheck && npm test --if-present) >"$log" 2>&1; then
    echo "ok    $id  $(grep -E '^ *Tests |^# pass|^ℹ pass' "$log" | tail -1 | tr -s ' ')"; rm -f "$log"
  else
    echo "FAIL  $id  log: $log"; failed+=("$id")
  fi
done
[ ${#failed[@]} -eq 0 ]
