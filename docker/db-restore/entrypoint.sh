#!/bin/sh
# Whole-cluster restore (Phase 8 / E1). Idle until the sidecar's control API
# writes /staging/restore-request.json (marker) plus handoff files:
#   walg.env                 environment lines for the destination creds (already decrypted)
#   backup-name              backup to fetch (optional; empty = latest)
#   recovery-target-time | recovery-target-lsn   one line each (optional)
# Then: fetch base backup, replay staged WAL to the target, promote, serve.
set -eu
MARKER=/staging/restore-request.json
echo "[db-restore] waiting for restore request ($MARKER)"
while [ ! -f "$MARKER" ]; do sleep 2; done
echo "[db-restore] $(cat "$MARKER")"

set -a
. /staging/walg.env
set +a

BACKUP_NAME="$(cat /staging/backup-name 2>/dev/null || true)"
if [ -n "$BACKUP_NAME" ]; then
  wal-g backup-fetch "$PGDATA" "$BACKUP_NAME"
else
  wal-g backup-fetch "$PGDATA"
fi
# Destination creds are only for backup-fetch; drop them before postgres
# starts so they never land in the server's process env.
unset WALG_FILE_PREFIX WALG_S3_PREFIX AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_ENDPOINT AWS_S3_FORCE_PATH_STYLE

if [ -f /staging/recovery-target-time ]; then
  printf "recovery_target_time = '%s'\n" "$(cat /staging/recovery-target-time)" >> "$PGDATA/postgresql.auto.conf"
fi
if [ -f /staging/recovery-target-lsn ]; then
  printf "recovery_target_lsn = '%s'\n" "$(cat /staging/recovery-target-lsn)" >> "$PGDATA/postgresql.auto.conf"
fi
printf "restore_command = 'cp /staging/wal/%%f %%p'\n" >> "$PGDATA/postgresql.auto.conf"
printf "recovery_target_action = 'promote'\n" >> "$PGDATA/postgresql.auto.conf"
touch "$PGDATA/recovery.signal"

exec /usr/local/bin/docker-entrypoint.sh postgres