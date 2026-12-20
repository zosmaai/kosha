#!/usr/bin/env bash
# Phase 8 / E1 backup drill: seed -> backup -> mutate -> restore -> verify.
# Full-restore leg verifies seeded + mutated rows; PITR leg verifies a target
# before the last mutation excludes it. Exits non-zero on any failure.
set -euo pipefail
cd "$(dirname "$0")/.."

TOKEN="${KOSHA_BACKUP_API_TOKEN?}"
DB_PASS="${KOSHA_DB_PASSWORD:-brain}"
PSQL="docker compose exec -T db psql -U brain -d brain -v ON_ERROR_STOP=1 -tA"
RESTORE_PSQL="docker compose exec -T db-restore psql -U brain -d brain -v ON_ERROR_STOP=1 -tA"
# Volume cleanup scoped to THIS compose project — a bare `--filter name=db_restore`
# would substring-match other projects' volumes host-wide.
PROJECT=$(docker compose config --format json | grep -o '"name": *"[^"]*"' | head -1 | sed 's/.*: *"//; s/"$//')
rm_restore_volume() {
  docker volume ls -q \
    --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.volume=db_restore" |
    xargs -r docker volume rm >/dev/null 2>&1 || true
}

sidecar() { # sidecar '<node fetch expression, resolves to body text>'
  docker compose exec -T backup node --input-type=module -e "$1"
}
api() { # api <METHOD> <PATH> [body]
  local method="$1" path="$2" body="${3:-}"
  sidecar "
    const res = await fetch('http://localhost:8793${path}', {
      method: '${method}',
      headers: { authorization: 'Bearer ${TOKEN}', 'content-type': 'application/json' },
      ${body:+body: JSON.stringify(${body}),}
    });
    process.stdout.write(await res.text());
    if (!res.ok) process.exit(1);
  "
}
pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1" >&2; exit 1; }

# wal-g FS storage refuses a prefix whose directory does not exist, and a
# fresh `backups` volume is empty — the drill hardcodes this prefix below.
docker compose exec -T backup mkdir -p /backups/kosha-drill

echo "== drill: preflight"
$PSQL -c "SELECT 1" >/dev/null || fail "db not reachable"
sidecar "const r = await fetch('http://localhost:8793/backups', { headers: { authorization: 'Bearer ${TOKEN}' } }); if (r.status !== 200) process.exit(1);" \
  || fail "sidecar API not healthy (is KOSHA_BACKUP_API_TOKEN set?)"
pass "preflight"

echo "== drill: destination secret (file type, /backups/kosha-drill)"
DEST_JSON='{"type":"file","prefix":"/backups/kosha-drill"}'
printf '%s' "$DEST_JSON" > /tmp/kosha-drill-dest.json
docker compose cp /tmp/kosha-drill-dest.json app:/tmp/kosha-drill-dest.json
docker compose exec -T app npm run sources -- store-key --name backup.destination --file /tmp/kosha-drill-dest.json \
  || fail "could not store backup.destination"
pass "destination secret"

echo "== drill: dashboard auth (upload-token bearer)"
# add-user exits 1 on a duplicate — re-runs on the same stack are fine.
docker compose exec -T app sh -c 'cd web && npx tsx scripts/add-user.ts --email drill@kosha.local --name Drill --entity drill' >/dev/null 2>&1 || true
DRILL_TOKEN="kosha-drill-token"
DRILL_HASH=$(printf '%s' "$DRILL_TOKEN" | sha256sum | cut -d' ' -f1)
$PSQL -c "INSERT INTO agent_tokens (user_id, token_hash) SELECT id, '$DRILL_HASH' FROM \"user\" WHERE email = 'drill@kosha.local' ON CONFLICT (token_hash) DO NOTHING;" >/dev/null
DASH="http://localhost:${KOSHA_PORT:-8791}"
dash() { # dash <METHOD> <PATH> [json-body] — dashboard API, host side, bearer
  local method="$1" path="$2" body="${3:-}"
  local args=(-sf -X "$method" "$DASH$path" -H "authorization: Bearer $DRILL_TOKEN" -H 'content-type: application/json')
  [[ -n "$body" ]] && args+=(--data "$body")
  curl "${args[@]}"
}
dash GET /api/backup >/dev/null || fail "dashboard API not reachable with drill token"
pass "dashboard auth"

echo "== drill: seed + backup"
$PSQL -c "CREATE TABLE IF NOT EXISTS drill (id int); DELETE FROM drill; INSERT INTO drill VALUES (1);"
# Two switches complete the current segment so wal-receive has a full one to ship.
$PSQL -c "SELECT pg_switch_wal(); SELECT pg_switch_wal();" >/dev/null
sleep 3
api POST /backups >/dev/null || fail "POST /backups failed"
pass "seed + backup"

echo "== drill: mutate + full restore"
$PSQL -c "INSERT INTO drill VALUES (2);"
$PSQL -c "SELECT pg_switch_wal();" >/dev/null
# shortcut: fixed sleep; wal-receive uploads the switched segment within a
# second on a file destination — poll the destination if this ever flakes.
sleep 5
api POST /restore '{}' >/dev/null || fail "POST /restore failed"

docker compose up -d db-restore >/dev/null
# Wait for the restored cluster to accept queries (promote after recovery).
for i in $(seq 1 60); do
  docker compose exec -T db-restore pg_isready -U brain -d brain >/dev/null 2>&1 && break
  sleep 2
  [ "$i" = 60 ] && fail "db-restore did not come up"
done
COUNT=$($RESTORE_PSQL -c "SELECT count(*) FROM drill;")
[ "$COUNT" = 2 ] || fail "full restore: expected 2 rows, got $COUNT"
pass "full restore (seed + mutate visible)"

echo "== drill: dashboard settings + on-demand backup"
dash PUT /api/backup '{"retention":3,"schedule":"0 4 * * *"}' >/dev/null
SETTINGS=$(dash GET /api/backup)
grep -qF '"retention":3' <<<"$SETTINGS" || fail "dashboard: retention row not reflected"
grep -qF '"schedule":"0 4 * * *"' <<<"$SETTINGS" || fail "dashboard: schedule row not reflected"
dash POST /api/backup >/dev/null || fail "dashboard POST /api/backup failed"
$PSQL -c "SELECT pg_switch_wal();" >/dev/null
sleep 3
# The scheduler must not fire a base backup while the PITR leg is in flight
# (a due push would start past TARGET and break stageRestore's newest-backup
# pick). Clear the schedule for the leg; re-enable it after the leg passes.
dash PUT /api/backup '{"schedule":null}' >/dev/null || fail "dashboard: schedule clear failed"
pass "dashboard settings + backup-now"

echo "== drill: PITR leg (target before mutation 3)"
docker compose rm -sf db-restore >/dev/null 2>&1 || true
rm_restore_volume
TARGET=$($PSQL -c "SELECT now();")
$PSQL -c "INSERT INTO drill VALUES (3);"
$PSQL -c "SELECT pg_switch_wal();" >/dev/null
sleep 5 # see full-restore leg: wait for wal-receive to ship the switched segment
# E2 Done criterion: the PITR trigger goes through the dashboard API — the
# same surface the /backup picker uses.
dash POST /api/backup/restore "{\"recoveryTargetTime\":\"${TARGET}\"}" >/dev/null || fail "dashboard PITR restore request failed"
docker compose up -d db-restore >/dev/null
for i in $(seq 1 60); do
  docker compose exec -T db-restore pg_isready -U brain -d brain >/dev/null 2>&1 && break
  sleep 2
  [ "$i" = 60 ] && fail "db-restore (PITR) did not come up"
done
COUNT=$($RESTORE_PSQL -c "SELECT count(*) FROM drill;")
[ "$COUNT" = 2 ] || fail "PITR restore: expected 2 rows (mutation 3 excluded), got $COUNT"
pass "PITR restore (target honored)"
dash PUT /api/backup '{"schedule":"0 4 * * *"}' >/dev/null || fail "dashboard: schedule re-enable failed"

echo "== drill: cleanup"
docker compose rm -sf db-restore >/dev/null 2>&1 || true
rm_restore_volume
echo "DRILL PASS"
