#!/usr/bin/env bash
# Seeded end-to-end proof that pi and claude actually use kosha live memory.
# Prereqs (see Step 2): server deployed with T1–T6, pi extension installed,
# claude plugin updated from the zosmaai/kosha marketplace, token in
# ~/.config/kosha/sync.json, pi + claude CLIs, KOSHA_DSN for teardown
# (supersession — the no-delete invariant). The harnesses call the INSTALLED
# ~/.config/kosha/sync.mjs (copied there by connectors/install.sh), not the
# repo copy.
set -euo pipefail
: "${KOSHA_DSN:?set KOSHA_DSN for teardown}"
SYNC_JSON="$HOME/.config/kosha/sync.json"
ENGINE="$HOME/.config/kosha/sync.mjs"
URL="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$SYNC_JSON','utf8')).koshaUrl)")"
TOKEN="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$SYNC_JSON','utf8')).token)")"
RUN="proof-$(date +%s)"
# One dedicated entity (spec §6); the run tag rides on the content, not the name.
ENTITY="proof-harness"
# Distinctive day that cannot collide with real production memory (the old
# "fifth" fact collided with arjun's real "7th, changed from the 5th" memory).
FACT="accounting closes the books on the 23rd of every month ($RUN)"

CREATED_ROW=0
cleanup() {
  local status=$?
  local ok=1
  psql "$KOSHA_DSN" -q -c "UPDATE memories SET status='superseded', updated_at=now() WHERE content LIKE '%$RUN%' AND status='active'" >/dev/null || ok=0
  if [ "$CREATED_ROW" = "1" ]; then
    # This run created the entities row: blank the bio. Supersession only — never DELETE.
    psql "$KOSHA_DSN" -q -c "UPDATE entities SET bio='' WHERE name='$ENTITY'" >/dev/null || ok=0
  fi
  if [ "$ok" = "0" ]; then
    # Loud, never silent: a failed teardown leaks active proof memories into production recall.
    echo "proof: TEARDOWN FAILED — proof data may remain active in production. Supersede manually: UPDATE memories SET status='superseded' WHERE content LIKE '%$RUN%'" >&2
    status=1
  fi
  exit "$status"
}
trap cleanup EXIT

# The existing token must still resolve after the upload_tokens -> agent_tokens
# rename (T1 acceptance): whoami is bearer-only and proves it.
curl -sf "$URL/api/whoami" -H "authorization: Bearer $TOKEN" >/dev/null

echo "seed: $FACT"
SEED="$(curl -sf -X POST "$URL/api/remember" -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d "{\"category\":\"fact\",\"content\":\"$FACT\",\"entity\":\"$ENTITY\",\"kind\":\"agent\"}")"
# curl -sf passes on {"action":"rejected"} too — check the action explicitly.
case "$SEED" in *'"action":"inserted"'*) ;; *) echo "seed not inserted: $SEED"; exit 1;; esac
# Never clobber a pre-existing proof-harness bio: if the row already exists,
# leave it alone (the proof rides on the memory content + run tag, not the bio).
if [ -n "$(psql "$KOSHA_DSN" -tAc "SELECT 1 FROM entities WHERE name='$ENTITY'")" ]; then
  echo "note: $ENTITY already exists — bio left untouched"
else
  CREATED_ROW=1
  psql "$KOSHA_DSN" -q -c "INSERT INTO entities (kind,name,bio) VALUES ('agent','$ENTITY','proof entity: answers accounting questions')" >/dev/null
fi

pass=0
# Proof hygiene: live capture/backfill must not write to production memory
# during the run; injection (recall/directory) still works.
export KOSHA_SYNC_DISABLE=1
echo "pi:"
PI_OUT="$(pi -p "When does accounting close the books?" 2>/dev/null || true)"
if echo "$PI_OUT" | grep -Eqi "23rd|twenty-third"; then echo "  ok: pi used memory"; pass=$((pass+1)); else echo "  FAIL: pi output lacked the fact"; fi
echo "claude:"
CL_OUT="$(claude -p "When does accounting close the books?" 2>/dev/null || true)"
if echo "$CL_OUT" | grep -Eqi "23rd|twenty-third"; then echo "  ok: claude used memory"; pass=$((pass+1)); else echo "  FAIL: claude output lacked the fact"; fi
echo "directory:"
if node "$ENGINE" directory --query "$ENTITY" | grep -q "$ENTITY"; then echo "  ok: directory lists the seed"; pass=$((pass+1)); else echo "  FAIL: directory"; fi

if [ "$pass" -eq 3 ]; then echo "proof passed (3/3); teardown superseded proof memories"; else echo "proof failed ($pass/3)"; exit 1; fi