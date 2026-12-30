#!/usr/bin/env bash
# Starts a throwaway bb with made-up projects, threads and pull requests, and installs the plugins into it.
# It uses stand-ins for gh, claude and codex and their own folders (env.sh), but the real HOME: look at every picture.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); root=$(cd "$here/../.." && pwd)
"$here/down.sh"
export BB_DEMO_DIR=${BB_DEMO_DIR:-/tmp/bb-demo}
mkdir -p "$BB_DEMO_DIR"/{data,claude,codex,gh,zsh,bin,work}
node=$(command -v node)
app=${BB_APP_PACKAGE:-/Applications/bb.app/Contents/Resources/app.asar.unpacked/node_modules/bb-app}
stub() { printf '#!/bin/sh\nexec %s "$@"\n' "$2" > "$BB_DEMO_DIR/bin/$1"; chmod +x "$BB_DEMO_DIR/bin/$1"; }
stub bb "\"$node\" \"$app/dist/bb.js\""
stub gh "\"$node\" \"$here/gh.ts\""
stub claude "\"$node\" \"$here/claude.ts\""
stub codex "\"$node\" \"$here/codex.ts\""
stub docker false
# bb rebuilds PATH from the login shell; an own ZDOTDIR keeps the stand-ins first there too.
for rc in .zshenv .zprofile .zshrc; do echo "export PATH=\"$BB_DEMO_DIR/bin:\$PATH\"" > "$BB_DEMO_DIR/zsh/$rc"; done
cat > "$BB_DEMO_DIR/env.sh" <<ENV
clean=(env -i HOME="$HOME" USER="$USER" TMPDIR="${TMPDIR:-/tmp}" LANG=en_US.UTF-8 SHELL=/bin/zsh
  PATH="$BB_DEMO_DIR/bin:$(dirname "$node"):/usr/bin:/bin:/usr/sbin:/sbin" ZDOTDIR="$BB_DEMO_DIR/zsh"
  GH_CONFIG_DIR="$BB_DEMO_DIR/gh" CLAUDE_CONFIG_DIR="$BB_DEMO_DIR/claude" CODEX_HOME="$BB_DEMO_DIR/codex" GIT_CONFIG_GLOBAL=/dev/null
  BB_TELEMETRY=false BB_DATA_DIR="$BB_DEMO_DIR/data" BB_HOST_DAEMON_PORT=48887 BB_SERVER_URL=http://127.0.0.1:48886)
ENV
. "$BB_DEMO_DIR/env.sh"
demo() { "${clean[@]}" "$BB_DEMO_DIR/bin/bb" "$@"; }
id() { python3 -I -c 'import json,sys; d=json.load(sys.stdin); print((d.get(sys.argv[1]) or d)["id"])' "$1"; }

nohup "${clean[@]}" NODE_ENV=production "$node" "$app/dist/bb-app.js" --data-dir "$BB_DEMO_DIR/data" \
  --server-port 48886 --host-daemon-port 48887 --bundled > "$BB_DEMO_DIR/server.log" 2>&1 &
for _ in $(seq 90); do curl -sf http://127.0.0.1:48886/health >/dev/null && break; sleep 1; done
for _ in $(seq 30); do demo machine list | grep -q connected && break; sleep 1; done
demo machine rename "$(demo machine list --json | python3 -I -c 'import json,sys; d=json.load(sys.stdin); print((d if isinstance(d,list) else d.get("machines") or d.get("hosts"))[0]["id"])')" "Demo Mac"

# A copy: installing from this checkout would rebuild the plugins of a bb that runs them from here.
cp -Rc "$root" "$BB_DEMO_DIR/repo" 2>/dev/null || cp -R "$root" "$BB_DEMO_DIR/repo"
(cd "$BB_DEMO_DIR/repo" && "${clean[@]}" BB_DEMO=1 scripts/install.sh)

demo plugin config provider-acp set customAgents "[{\"id\":\"demo\",\"displayName\":\"Demo agent\",\"command\":\"$node\",\"args\":[\"$here/agent.ts\"]}]" >/dev/null
demo thread-list prefs set organizationMode '"project"' >/dev/null
demo thread-list prefs set rowActions '["new-subthread/create","bb--core/archive"]' >/dev/null
presets=""
for name in acme-web acme-api recipes; do
  work=$BB_DEMO_DIR/work/$name; mkdir -p "$work"
  (cd "$work" && git init -q -b main && echo "# $name" > README.md && git add . && git -c user.name=demo -c user.email=demo@example.com commit -qm "Initial commit")
  declare "project_${name//-/_}=$(demo project create --name "$name" --root "$work" --json | id project)"
  case $name in
    acme-web) buttons='{"label":"Task","command":"/build "},{"label":"Review","command":"/review"}' ;;
    acme-api) buttons='{"label":"Task","command":"/build "},{"label":"Release","command":"/release"}' ;;
    *) buttons='{"label":"New feature","command":"Add "}' ;;
  esac
  presets="$presets${presets:+,}{\"project\":\"$work\",\"presets\":[$buttons]}"
done
demo plugin config start-presets set config "{\"providerId\":\"acp-demo\",\"model\":\"acp-default\",\"permissionMode\":\"accept-edits\",\"groups\":[$presets],\"factories\":[]}" >/dev/null

say() { demo thread spawn --project "$1" --title "$2" --prompt "$3" --permission-mode accept-edits --json --provider "${4:-acp-demo}" "${@:5}" | id thread; }
say "$project_acme_web" "Guest cart" "Build a cart for guests who are not signed in"
say "$project_acme_web" "Dark theme in the profile" "Add a dark theme to the profile settings"
say "$project_acme_web" "Card payments" "Add card payments"
say "$project_acme_web" "Price filter" "Add a price filter to the catalog" codex --model gpt-6-sol
say "$project_acme_api" "Rate limit for search" "Limit the number of search requests"
say "$project_acme_api" "Orders report" "Build a report on this week's orders"
say "$project_acme_api" "Update dependencies" "Update the dependencies"
say "$project_acme_api" "Faster search" "Make the product search faster: measure first, then fix" claude-code --model claude-opus-5-5
parent=$(say "$project_recipes" "Import recipes from PDF" "Add an import of recipes from PDF")
say "$project_recipes" "Parse the tables" "Parse the ingredient tables:
- Find the headers of the tables
- Bring portions and units to one form
- Check the import on three recipes
Do not round fractions in the amounts." acp-demo --parent-thread "$parent"
# An automation whose runs are invented records (plugins/security-watch/scripts/fixtures.ts).
sw=$BB_DEMO_DIR/sw
automation=$(demo automation create --project "$project_acme_web" --name "Security check" --cron "0 0,12 * * *" --timezone UTC --interpreter bash --json \
  --script "SECURITY_WATCH_STATE=$sw/state $sw/shop/.venv/bin/python3 $sw/shop/audit.ts run" | id automation)
"$node" "$root/plugins/security-watch/scripts/fixtures.ts" "$sw" --scenario waiting --db "$BB_DEMO_DIR/data/plugins/automations/data.db" --automation "$automation" >/dev/null
demo plugin config security-watch set repoPath "$sw/shop" >/dev/null
demo plugin config security-watch set engineScript audit.ts >/dev/null
demo plugin config security-watch set stateFolder "$sw/state" >/dev/null
echo "Demo bb: http://127.0.0.1:48886. Screenshots: node scripts/demo/shots.ts. Stop: scripts/demo/down.sh"
