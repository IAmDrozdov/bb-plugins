#!/usr/bin/env bash
# Records the images as looked at. Run it only after opening every changed one at full size.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
find plugins -path '*/node_modules' -prune -o -path '*/screenshots/*.png' -print | sort | xargs shasum -a 256 > screenshots.sha256
cat screenshots.sha256
