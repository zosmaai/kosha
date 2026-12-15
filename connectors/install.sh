#!/usr/bin/env bash
# kosha connectors installer: writes config + engine, runs the one-time full
# backup of every reachable store (pi + claude; opencode history comes from
# the opencode plugin itself). Detached — never blocks.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KOSHA_URL="${KOSHA_URL:-https://devserver.tail3ff43a.ts.net:8791}"
TOKEN="${KOSHA_UPLOAD_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -t 0 ]; then read -rsp "kosha upload token: " TOKEN; echo; fi
[ -n "$TOKEN" ] || { echo "set KOSHA_UPLOAD_TOKEN or run on a tty" >&2; exit 1; }

# JSON-escape backslash and quote so token/URL can't break the config file.
json_escape() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

mkdir -p "$HOME/.config/kosha"
umask 077
printf '{\n  "koshaUrl": "%s",\n  "token": "%s"\n}\n' "$(json_escape "$KOSHA_URL")" "$(json_escape "$TOKEN")" > "$HOME/.config/kosha/sync.json"
# umask only guards creation; an existing file keeps its mode — force 0600.
chmod 600 "$HOME/.config/kosha/sync.json"
umask 022
cp "$HERE/sync.mjs" "$HOME/.config/kosha/sync.mjs"
# The opencode step printed below copies into this dir; create it so a fresh
# machine's cp can't fail with "No such file or directory".
mkdir -p "$HOME/.config/opencode/plugin"

# Full backup, detached.
( node "$HOME/.config/kosha/sync.mjs" backup-all >/dev/null 2>&1 & ) &

echo "installed. Full backup running in the background."
echo "Next steps per harness:"
echo "  pi:       pi install $HERE/pi"
echo "  claude:   claude plugin marketplace add zosmaai/kosha && claude plugin install kosha-sync"
echo "  opencode: cp $HERE/opencode/kosha-sync.ts ~/.config/opencode/plugin/kosha-sync.ts"
