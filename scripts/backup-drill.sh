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

echo "== drill: PITR leg (target before mutation 3)"
docker compose rm -sf db-restore >/dev/null 2>&1 || true
rm_restore_volume
TARGET=$($PSQL -c "SELECT now();")
$PSQL -c "INSERT INTO drill VALUES (3);"
$PSQL -c "SELECT pg_switch_wal();" >/dev/null
sleep 5 # see full-restore leg: wait for wal-receive to ship the switched segment
api POST /restore "{\"recoveryTargetTime\":\"${TARGET}\"}" >/dev/null || fail "PITR restore request failed"
docker compose up -d db-restore >/dev/null
for i in $(seq 1 60); do
  docker compose exec -T db-restore pg_isready -U brain -d brain >/dev/null 2>&1 && break
  sleep 2
  [ "$i" = 60 ] && fail "db-restore (PITR) did not come up"
done
COUNT=$($RESTORE_PSQL -c "SELECT count(*) FROM drill;")
[ "$COUNT" = 2 ] || fail "PITR restore: expected 2 rows (mutation 3 excluded), got $COUNT"
pass "PITR restore (target honored)"

echo "== drill: cleanup"
docker compose rm -sf db-restore >/dev/null 2>&1 || true
rm_restore_volume
echo "DRILL PASS"
