/**
 * The bootstrap script teammates pipe into bash. Served by the dashboard host
 * so __KOSHA_URL__ is replaced with the right host at serve time. The token
 * reaches curl through --config <(…), never as a command-line argument.
 */
export function bootstrapScript(koshaUrl: string): string {
  return `#!/usr/bin/env bash
# kosha session upload: pack your pi sessions and push them to the devserver.
# Token: set KOSHA_UPLOAD_TOKEN (from the /setup page) or paste it when prompted.
set -euo pipefail
KOSHA_URL="\${KOSHA_URL:-${koshaUrl}}"
SRC="\${KOSHA_SESSIONS:-$HOME/.pi/agent/sessions}"
TOKEN="\${KOSHA_UPLOAD_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -t 0 ]; then read -rsp "kosha upload token: " TOKEN; echo; fi
[ -n "$TOKEN" ] || { echo "set KOSHA_UPLOAD_TOKEN or run on a tty" >&2; exit 1; }
[ -d "$SRC" ] || { echo "no sessions directory at $SRC" >&2; exit 1; }
tar -C "$SRC" -czf - . | curl -fsS \\
  --config <(printf 'header = "authorization: Bearer %s"\\nurl = "%s/api/upload-sessions"\\n' "$TOKEN" "$KOSHA_URL") \\
  --data-binary @-
echo
`;
}
