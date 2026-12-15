#!/usr/bin/env bash
# SessionEnd hook: read transcript_path from stdin, ship it detached, exit 0.
set -euo pipefail
INPUT="$(cat)"
TRANSCRIPT="$(printf '%s' "$INPUT" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).transcript_path??"")}catch{}})')"
[ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ] || exit 0
ENGINE="$HOME/.config/kosha/sync.mjs"
[ -f "$ENGINE" ] || exit 0
( node "$ENGINE" ship --harness claude --file "$TRANSCRIPT" >/dev/null 2>&1 & ) &
exit 0
