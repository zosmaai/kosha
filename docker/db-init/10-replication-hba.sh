#!/bin/sh
# Fresh-volume hook (Phase 8 / E1): allow the backup sidecar's replication role
# to connect for WAL streaming. Appends only if absent; existing volumes follow
# the runbook in docs/backup.md §Setup. $PGDATA is set by the postgres entrypoint.
set -eu
PG_HBA="$PGDATA/pg_hba.conf"
if ! grep -q "host replication kosha_replicator" "$PG_HBA"; then
  echo "host replication kosha_replicator all scram-sha-256" >> "$PG_HBA"
  echo "[db-init] added replication pg_hba entry for kosha_replicator"
fi