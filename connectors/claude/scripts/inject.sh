#!/usr/bin/env bash
# UserPromptSubmit hook: save this session's prompt on EVERY prompt (Stop
# capture reads it), and on the session's first prompt that recalls a
# non-empty block, inject it as additionalContext. Fail-open: always exit 0.
set -euo pipefail
trap 'exit 0' ERR
INPUT="$(cat)"
ENGINE="$HOME/.config/kosha/sync.mjs"
STATE="$HOME/.config/kosha/claude-inject-state.json"
[ -f "$ENGINE" ] || exit 0
SID="$(printf '%s' "$INPUT" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).session_id??""))}catch{}})')"
PROMPT="$(printf '%s' "$INPUT" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).prompt??""))}catch{}})')"
[ -n "$SID" ] && [ -n "$PROMPT" ] || exit 0
# Save the prompt BEFORE the seen check — one prompt per session, so Stop can
# pair it with the reply. Writes go through a pid-suffixed temp file + rename,
# same as sync.mjs saveState.
# Prompts are private: temp file gets 0600 before rename. Capped at 200 entries
# (oldest dropped) so a session that never fires Stop cannot grow the file forever.
node -e 'const fs=require("fs"),path=require("path");const [file,sid,prompt]=process.argv.slice(1);let st={};try{st=JSON.parse(fs.readFileSync(file,"utf8"))}catch{}st.prompts=st.prompts||{};st.prompts[sid]=prompt;const ks=Object.keys(st.prompts);if(ks.length>200)for(const k of ks.slice(0,ks.length-200))delete st.prompts[k];fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+"."+process.pid+".tmp";fs.writeFileSync(tmp,JSON.stringify(st));fs.chmodSync(tmp,0o600);fs.renameSync(tmp,file);' "$STATE" "$SID" "$PROMPT" || true
# Once per session — and only marked seen once recall actually returned
# something: an empty recall must not burn the session's one injection
# (retry on the next prompt instead).
node -e 'try{const st=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(st.seen&&st.seen[process.argv[2]])process.exit(1)}catch{}' "$STATE" "$SID" || exit 0
BLOCK="$(node "$ENGINE" recall --query "$PROMPT" 2>/dev/null || true)"
[ -n "$BLOCK" ] || exit 0
# Mark seen — bounded: reset past 200 sessions (old sessions are long done).
node -e 'const fs=require("fs");const [file,sid]=process.argv.slice(1);let st={};try{st=JSON.parse(fs.readFileSync(file,"utf8"))}catch{}st.seen=st.seen||{};if(Object.keys(st.seen).length>200)st.seen={};st.seen[sid]=1;const tmp=file+"."+process.pid+".tmp";fs.writeFileSync(tmp,JSON.stringify(st));fs.chmodSync(tmp,0o600);fs.renameSync(tmp,file);' "$STATE" "$SID" || true
printf '%s' "$BLOCK" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"UserPromptSubmit",additionalContext:s}}))})'
exit 0