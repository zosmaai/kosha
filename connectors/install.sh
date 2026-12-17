#!/usr/bin/env bash
# kosha connectors installer: writes config + engine. Existing pi/claude
# sessions are uploaded only after an explicit yes on a tty; otherwise the
# manual backup command is printed. Detached — never blocks.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KOSHA_URL="${KOSHA_URL:?set KOSHA_URL=https://<server>:8791 — see docs/install.md}"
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

# Existing-session backup is opt-in: count pi + claude transcripts (same roots
# the engine's backup-all scans), ask on a tty, skip on non-interactive runs.
count=$(find "$HOME/.pi/agent/sessions" "$HOME/.claude/projects" -type f -name '*.jsonl' 2>/dev/null | wc -l || true)
bytes=$(find "$HOME/.pi/agent/sessions" "$HOME/.claude/projects" -type f -name '*.jsonl' -print0 2>/dev/null | xargs -0 -r du -cb 2>/dev/null | tail -1 | cut -f1 || true)
bytes=${bytes:-0}
upload_all=0
if [ "$count" -gt 0 ] && [ -t 0 ]; then
  printf 'kosha: %d existing session file(s), ~%s. Upload them now? [y/N] ' "$count" "$(numfmt --to=iec "$bytes" 2>/dev/null || echo "${bytes}B")"
  read -r reply || true
  case "$reply" in [yY]*) upload_all=1 ;; esac
fi

if [ "$upload_all" = 1 ]; then
  ( node "$HOME/.config/kosha/sync.mjs" backup-all >/dev/null 2>&1 & ) &
  echo "installed. Full backup running in the background."
else
  echo "installed. Existing sessions were NOT uploaded."
  echo "To back them up later: node $HOME/.config/kosha/sync.mjs backup-all"
fi
echo "Next steps per harness:"
echo "  pi:       pi install $HERE/pi"
echo "  claude:   claude plugin marketplace add zosmaai/kosha && claude plugin install kosha-sync"
echo "  opencode: cp $HERE/opencode/kosha-sync.ts ~/.config/opencode/plugin/kosha-sync.ts"