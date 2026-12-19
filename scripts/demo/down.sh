#!/usr/bin/env bash
# Stops the demo bb and deletes its folder.
set -uo pipefail
dir=${BB_DEMO_DIR:-/tmp/bb-demo}
pkill -f "bb-app.js --data-dir $dir/data" && sleep 3
pkill -f "$dir/data/"
case $dir in /tmp/*) rm -rf "$dir" ;; *) echo "Not deleting $dir: outside /tmp" ;; esac
exit 0
