#!/usr/bin/env bash
# Stop hook: capture this turn. The transcript file is not written yet when
# Stop fires, so the reply comes from last_assistant_message on stdin and the
# prompt from the state file inject.sh maintained (per session). The capture
# child is detached + unref'd so the hook never blocks; fail-open.
set -euo pipefail
trap 'exit 0' ERR
INPUT="$(cat)"
ENGINE="$HOME/.config/kosha/sync.mjs"
STATE="$HOME/.config/kosha/claude-inject-state.json"
[ -f "$ENGINE" ] || exit 0
printf '%s' "$INPUT" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  try{
    const fs=require("fs"),cp=require("child_process");
    const j=JSON.parse(s);
    const reply=String(j.last_assistant_message??"");
    const sid=String(j.session_id??"");
    if(!reply.trim()||!sid)process.exit(0);
    let st={};try{st=JSON.parse(fs.readFileSync(process.argv[1],"utf8"))}catch{}
    const prompt=String((st.prompts||{})[sid]??"");
    if(!prompt.trim())process.exit(0);
    // consume the prompt for this session: one capture per prompt, not one global slot
    delete st.prompts[sid];
    const tmp=process.argv[1]+"."+process.pid+".tmp";
    fs.writeFileSync(tmp,JSON.stringify(st));fs.chmodSync(tmp,0o600);fs.renameSync(tmp,process.argv[1]);
    const payload={prompt,reply,provenance:{machine:"claude",session_id:sid}};
    const c=cp.spawn(process.execPath,[process.argv[2],"capture","--stdin"],{detached:true,stdio:["pipe","ignore","ignore"]});
    c.on("error",()=>{});
    // EPIPE guard: the capture child may exit before reading stdin (missing
    // config, KOSHA_SYNC_DISABLE, payload > pipe buffer) — never crash the hook.
    c.stdin.on("error",()=>{});
    c.stdin.end(JSON.stringify(payload));
    c.unref(); // never block the hook on the capture child
  }catch{}
})' "$STATE" "$ENGINE"
exit 0