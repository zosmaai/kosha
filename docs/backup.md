# Backup / restore (Phase 8 / E1)

WAL-G sidecar (`backup` service) streams WAL over a replication connection;
a token-gated control API triggers on-demand base backups and PITR staging;
`db-restore` restores a whole cluster to any point and exposes it on
127.0.0.1:8792 (compose profile `restore`) for inspection. Cutover is manual
(§Cutover). The dashboard (Phase 9) must never trigger anything that destroys
live data.

## Setup

Fresh volumes need nothing: `docker/db-init/10-replication-hba.sh` adds the
replication pg_hba entry, and the app's startup migrate creates the role.
One exception: a `file` destination needs its prefix directory to exist —
wal-g refuses a missing prefix dir. Create it before the first push
(`docker compose exec backup mkdir -p <prefix>`; the drill does this for
`/backups/kosha-drill`).

Existing volumes, once (runbook):

```bash
# 1. replication role + pg_backup_* grants (app restart also runs this via npm run migrate)
KOSHA_DB_REPLICATION_PASSWORD='<pw>' npm run migrate
# 2. pg_hba entry + reload
docker compose exec db sh -c 'grep -q "host replication kosha_replicator" "$PGDATA/pg_hba.conf" || echo "host replication kosha_replicator all scram-sha-256" >> "$PGDATA/pg_hba.conf"'
docker compose exec db psql -U brain -d brain -c "SELECT pg_reload_conf();"
# 3. destination secret (encrypted via D0; file or s3 shape below).
#    Needs KOSHA_SECRETS_KEY + KOSHA_DSN exported, or run inside the app
#    container: docker compose exec -T app npm run sources -- store-key ...
echo '{"type":"file","prefix":"/backups/kosha"}' > /tmp/dest.json
npm run sources -- store-key --name backup.destination --file /tmp/dest.json
```

Destination shapes (D0 secret `backup.destination`):
`{"type":"file","prefix":"/backups/kosha"}` or
`{"type":"s3","prefix":"s3://bucket/kosha","accessKeyId":"...","secretAccessKey":"...","endpoint":"https://...","forcePathStyle":true}`
(endpoint/forcePathStyle optional). The sidecar mounts the `backups` volume at
`/backups`; a `file` prefix must live under it (and its directory must exist).
No restart is needed after changing the `backup.destination` secret:
wal-receive re-resolves it on every pass (~5s), and backup-push resolves per
push.

Required env: `KOSHA_DB_REPLICATION_PASSWORD`, `KOSHA_BACKUP_API_TOKEN`,
`KOSHA_SECRETS_KEY`. `KOSHA_BACKUP_API_TOKEN` is read by both the sidecar and
the app service — an empty token makes the POST backup routes (backup-now,
restore) answer 503; GET stays readable and PUT still writes rows. Optional:
`KOSHA_BACKUP_API_URL` (default `http://backup:8793`),
`KOSHA_BACKUP_RETAIN_FULL` (default 7), `KOSHA_BACKUP_RPO_MS` (default
300000), `KOSHA_RESTORE_PORT` (default 8792), `KOSHA_ADMIN_EMAILS` (gates the
admin actions on /backup).

## RPO and retention

RPO target: **≤ 5 minutes**. The sidecar's control API runs `pg_switch_wal()`
every `KOSHA_BACKUP_RPO_MS` (idle-safe) — the sole RPO mechanism; `wal-receive`
ships completed segments. `archive_mode` stays off (so `archive_timeout` is a
no-op) — WAL never goes through archive_command.

`max_slot_wal_keep_size=2GB` bounds slot retention: if the sidecar is down
long enough that the `walg` slot is invalidated, the replication stream has a
**WAL gap**. wal-g only creates the slot when it does not exist, so an
invalidated slot still exists and wal-receive exits forever — recovery, in
order: on the live db run `SELECT pg_drop_replication_slot('walg');`, confirm
streaming resumed in `docker compose logs backup`, then `POST /backups` for a
fresh base backup and verify with a restore.

Retention: after every successful push (manual `POST /backups` or a scheduled
one), the sidecar runs `wal-g delete retain FULL <N> --confirm`, where N is
the `backup.retention` settings row when present, else
`KOSHA_BACKUP_RETAIN_FULL` (default 7). Bucket lifecycle rules (if any) are
the operator's call.

## Backups (on-demand)

The control API has no published port; reach it from the compose network or
via `docker compose exec backup node …` (token-gated):

```bash
docker compose exec -T backup node --input-type=module -e "
  const r = await fetch('http://localhost:8793/backups', { method: 'POST', headers: { authorization: 'Bearer ' + process.env.KOSHA_BACKUP_API_TOKEN } });
  console.log(r.status, await r.text());"
# GET /backups lists backups; POST /restore body: {} | {"backup":"base_..."} |
# {"recoveryTargetTime":"<ISO>"} | {"recoveryTargetLsn":"0/16B6C40"}
```

## Restore recipe

1. `POST /restore` with the target (or `{}` for full recovery). The sidecar
   stages WAL from the backup's start segment into `backup-staging` and
   writes the marker last.
2. Start the restore instance explicitly — it is compose-profile-gated, so
   plain `docker compose up -d` does NOT start it: `docker compose up -d
   db-restore`. It fetches the base backup, replays staged WAL to the
   target, **promotes**, and serves on `127.0.0.1:${KOSHA_RESTORE_PORT:-8792}`
   (host bind, inspection only); compose-network clients reach it at
   `db-restore:5432`.
3. Inspect: `docker compose exec db-restore psql -U brain -d brain …`.
4. Between restores: `docker compose rm -sf db-restore`, then remove its
   volume scoped to this compose project (backup-fetch needs an empty
   datadir; `<project>` is the compose project name — `docker compose config --format json | jq -r .name`
   (defaults to this directory's name):
   `docker volume ls -q --filter
   label=com.docker.compose.project=<project> --filter
   label=com.docker.compose.volume=db_restore | xargs -r docker volume rm`.
   After the next `POST /restore`, `docker compose up -d db-restore` again —
   the cleanup removed it. The sidecar clears the marker + target files on
   every `POST /restore`, so a recreated db-restore never fires on a stale
   request.

PITR granularity is the **whole cluster** — restoring into the live database
is not the product (locked decision, roadmap rev 7).

## Dashboard (Phase 9 / E2)

The web dashboard owns backup configuration over `/api/backup`:

- `GET /api/backup` — any signed-in caller: schedule, retention, whether a
  destination is set, and the sidecar's backup list (the list degrades to
  `backupsError` when the sidecar is unreachable; settings stay readable).
- `PUT /api/backup` — admins only (`KOSHA_ADMIN_EMAILS`): patch
  `backup.schedule` / `backup.retention` settings rows (null deletes a row)
  and/or replace the `backup.destination` secret. The scheduler re-reads the
  rows on its own 60s loop (independent of `KOSHA_BACKUP_RPO_MS`); schedule
  changes take effect from the next matching minute — no restart. The
  scheduler anchors a freshly-seen cron expression at first sighting, so
  enabling one never fires an instant catch-up backup.
- `POST /api/backup` — admins: trigger `wal-g push` now through the sidecar.
- `POST /api/backup/restore` — admins: stage a restore-to-any-point
  (`recoveryTargetTime`) through the sidecar. This NEVER touches live data:
  it writes a marker into `backup-staging`; starting the restored instance
  (`docker compose up -d db-restore`) and cutover stay manual runbook steps.

The dashboard reaches the sidecar over the compose network only
(`KOSHA_BACKUP_API_URL`, default `http://backup:8793`, bearer
`KOSHA_BACKUP_API_TOKEN`); an empty token makes the POST routes answer 503 —
GET still returns settings and PUT still writes rows.

## Export/import + redaction (Phase 9 / E3)

Per-entity export and import keep the append-only guarantee across stores:

- `npm run export -- --entity <name> [--format jsonl|markdown] [--out <file>]`
  dumps every row of one entity (active + superseded, chains intact) as JSONL
  (importable) or markdown (human-readable, not re-parsed). Exports re-emit
  redacted originals verbatim — export files contain original content until
  retention expires.
- `npm run import -- --file <export.jsonl>` inserts rows with their original
  UUIDs (re-keying would break `superseded_by` chains), keeping provenance,
  status and created_at. Rows are re-embedded, so `KOSHA_ENDPOINT` +
  `KOSHA_EMBEDDING_MODEL` must be reachable. Import never updates an existing
  row: a row whose UUID already exists, or whose `(entity, content_hash)`
  matches an ACTIVE row, is skipped as a duplicate — a superseded memory with
  identical text never blocks a new active one. Import does not re-judge
  (documented exception — restored rows keep their original provenance).
  Chains are wired after insert in one transaction; a file referencing an
  unknown `superseded_by` fails the whole import.
- Redaction (admin-only, `POST /api/memories/<id>/redact`): supersedes a
  memory with a `[redacted]` tombstone. Recall and the dashboard (curation
  chains, graph) never surface the original again — but the original row and
  its content stay in the DB and in backups until retention expires. That is
  an honest limit: byte-level erasure would require breaking append-only,
  which is rejected. Audit trail (provenance) survives. Redaction requires
  `KOSHA_ADMIN_EMAILS` set — an empty admin list makes every signed-in user
  an admin. It supersedes only the targeted row: an earlier version of the
  same memory (A superseded by B, then B redacted) still shows up in curation
  chains and the graph, and cannot be redacted afterwards (redaction needs an
  active row).
- CI: the drill (`.github/workflows/backup-drill.yml`) covers the
  export/import roundtrip (uuids + chains + provenance + dedupe) and the
  redaction tombstone on a GitHub-hosted runner.

## Disaster recovery

Normal path: the sidecar decrypts `backup.destination` via D0. If the DB is
gone (D0 with it), use the pre-stated exception: an **offline copy of the
master key + the encrypted destination blob** (`psql -c "SELECT blob FROM
secrets WHERE name='backup.destination'"` + `KOSHA_SECRETS_KEY`), submitted
as a DR override:

```json
{"dr":{"secretsKey":"<64 hex>","destinationBlob":"<blob>"}}
```

The sidecar decrypts the blob with that key and proceeds as normal.

## Cutover runbook (manual)

1. Drill/verify the restore instance on 8792 (rows present, target honored).
2. Freeze writes (stop `app` + `worker`), trigger a final `POST /backups`
   only if you want a newer base; otherwise restore to the desired target.
3. Point `KOSHA_DSN` for `app`/`worker` at the restore instance over the
   compose network — `postgres://brain:<pw>@db-restore:5432/brain` — and
   restart them. `127.0.0.1:8792` is a host-only inspection bind; containers
   on the compose network cannot reach it. The restore instance has already
   promoted.
4. Decommission the old db volume deliberately — never from the dashboard.

## Drill

`scripts/backup-drill.sh` (seed → backup → mutate → restore → verify, plus a
PITR leg) is the E1 Done criterion; its dashboard legs (settings, backup-now,
PITR trigger via `/api/backup*`) are the E2 Done criterion. Run it per §Setup
with the stack up; expected output ends with `DRILL PASS`.

Warning: the drill overwrites the `backup.destination` secret (to a
`/backups/kosha-drill` file prefix), creates a `drill` table in the target
database, and writes `backup.retention=3` plus `backup.schedule='0 4 * * *'`
settings rows. Run it against a scratch stack, not a live deployment — or
restore the real destination secret and clear the backup settings rows
afterwards (a leftover retention row of 3 would prune production backups to 3).

CI: `.github/workflows/backup-drill.yml` runs the same drill on a
GitHub-hosted Docker runner (push-to-main + workflow_dispatch, dummies only —
no tailnet, no secrets).

## Limits

- Single timeline (no standby promotion before backup).
- File-destination prefix must be a path inside the sidecar's `backups`
  volume; `db-restore` mounts the same volume read-only at the same path.
- The sidecar reads the db volume read-only; if a future WAL-G release needs
  write access to PGDATA during backup-push, revisit the mount (drill covers
  the current behavior).
- The dashboard's restore picker stages a separate instance — never the live
database; cutover stays a manual runbook step.