# CONTEXT.md

On-demand infrastructure facts for `kosha`. Load this only when a task needs it.
This is machine/deployment detail, not design — design lives in
`docs/superpowers/specs/`.

## Database

- **Host:** devserver (`zosma@devserver`, Tailscale `<devserver-tailnet-ip>`).
- **Container:** Docker `company-brain-db`, `pgvector/pgvector:0.8.7-pg18-trixie`,
  port `5435`.
- **Database / user:** `brain` / `brain`, password `<password>`.
- **DSN:** `postgres://brain:<password>@<devserver-tailnet-ip>:5435/brain`, supplied via the
  `KOSHA_DSN` env var (never committed). Reachable from omarchy over Tailscale.
- **Schema:** applied by `npm run migrate` (`scripts/migrate.ts`). Tables:
  `entities`, `memories`, plus pgvector + FTS indexes.

## LLM + embeddings

- **Endpoint:** llama-swap on cachyos (`<cachyos-tailnet-ip>:8001`), OpenAI-compatible,
  no auth. Also `devserver:8001` with a different model set — do not mix.
- **Model ids are not stable.** List them:
  `curl -s http://<cachyos-tailnet-ip>:8001/v1/models`. Configure
  `KOSHA_LLM_MODEL` / `KOSHA_EMBEDDING_MODEL` explicitly.
- **Embeddings:** `embeddinggemma-2`, dim `768` (`KOSHA_EMBEDDING_DIM`).

## Configuration

- **Server** (`web/`): every key lives in `/home/zosma/.config/kosha-web.env` on
  devserver — `KOSHA_DSN`, `KOSHA_ENDPOINT`, `KOSHA_LLM_MODEL`,
  `KOSHA_EMBEDDING_MODEL`, `KOSHA_EMBEDDING_DIM`, `KOSHA_ALLOWED_DOMAINS`,
  `KOSHA_AGENT_NAMES`, `KOSHA_DECISION_ENDPOINT`, `KOSHA_DECISION_TIMEOUT_MS`,
  `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET`; `MCP_RESOURCE_URL` is optional and defaults to
  `${BETTER_AUTH_URL}/api/mcp`.
- **Clients** carry no config at all: the entity is the `entity` claim on the
  OAuth token, never a setting. `pi mcp add kosha --url …`, `pi mcp login kosha`.
- The library still reads `KOSHA_*` (and a `kosha` key in
  `~/.pi/agent/settings.json`, `KOSHA_GLOBAL_SETTINGS` relocating it) for the
  admin scripts only: `npm run migrate`, `npm run backfill`, and the viewer
  (`KOSHA_VIEWER_PORT`).
- `KOSHA_SELF` names the entity a **backfill** writes as. Agent calls take it
  from the token.

## Connectors

- Engine `connectors/sync.mjs` + installer `connectors/install.sh`; config
  `~/.config/kosha/sync.json` (0600: `koshaUrl` + `token`). Uploads to
  `POST /api/upload-sessions`, which stages under `<entity>/<harness>/`.
- Client env: `KOSHA_URL`, `KOSHA_UPLOAD_TOKEN`. Engine test hooks:
  `KOSHA_SYNC_HOME`, `KOSHA_SYNC_DRY_RUN`, `KOSHA_SYNC_DUMP`.
- Server env: `KOSHA_STAGING_DIR` (nightly-sweep root, default `~/kosha-staging`).
- Runbook: `docs/connectors-runbook.md`. Install lines: runbook §1 / dashboard /setup.

## Decision layer

- Model: `drex-max-v1` on cachyos (`<cachyos-tailnet-ip>:5040`), `POST /v1/systemone`.
- Opt-in via `decisionEndpoint`; unset or `""` disables validate/judge/rerank
  entirely. `decisionTimeoutMs` defaults to 10000, positive number enforced.
- `decide()` calls are guarded by a 60 s in-process circuit breaker after any
  failure. See `docs/superpowers/specs/2026-12-13-kosha-decision-layer-design.md`.

## Backfill

- Source: agent session transcripts — pi `~/.pi/agent/sessions/**/*.jsonl`,
  claude `~/.claude/projects`, opencode via its plugin / staging dirs.
  `--format pi|claude|opencode` (default `pi`) picks the parser.
- Run: `npm run backfill -- --sessions '<glob>' --entity <name> [--dry-run]
  [--format pi|claude|opencode] [--cleanup]`. Distils each session through the
  same write path as the MCP `remember` tool. `--cleanup` unlinks files recorded
  as processed; failed distillations stay and retry.
- State/logs are written under `~/.local/state/` (the in-flight run used
  `~/.local/state/pi-company-brain/` before the rename).

## Backup (Phase 8 / E1)

- Sidecar isolation: `backup` service (docker/backup-sidecar) streams WAL via
  `wal-g wal-receive` (replication role `kosha_replicator`, never brain);
  control API on port 8793, compose-network only, bearer
  `KOSHA_BACKUP_API_TOKEN`. db volume mounted read-only.
- `db-restore` service (compose profile `restore` — start explicitly with
  `docker compose up -d db-restore`; plain `up -d` skips it) restores
  whole-cluster to any point (marker + handoff in `backup-staging` volume),
  promotes, serves on `127.0.0.1:${KOSHA_RESTORE_PORT:-8792}` for host
  inspection; compose-network clients use `db-restore:5432`.
  Cutover is manual: docs/backup.md.
- Volumes: `backups` (destination; `file` prefix must be under /backups),
  `backup-staging` (sidecar rw, db-restore ro), `db_restore`.
- Env: `KOSHA_DB_REPLICATION_PASSWORD` (migrate creates the role; pg_hba via
  docker/db-init on fresh volumes, runbook otherwise), `KOSHA_BACKUP_API_TOKEN`,
  `KOSHA_BACKUP_RETAIN_FULL` (7), `KOSHA_BACKUP_RPO_MS` (300000).
- Destination secret: D0 `backup.destination` (`{"type":"file"|"s3",…}`),
  stored via `npm run sources -- store-key`. DR: offline master key + blob
  as `{"dr":{…}}` override. Runbook + drill: docs/backup.md,
  scripts/backup-drill.sh.
- Phase 9 / E2 (ZOS-388): dashboard backup settings — `/backup` page +
  `/api/backup{,/restore}` (schedule/retention rows, destination secret,
  backup-now, PITR staging) + sidecar scheduler loop (own 60s tick, settings
  rows override env, retention row overrides KOSHA_BACKUP_RETAIN_FULL).
  Restore picker stages only — never touches live data. GH-hosted drill CI:
  .github/workflows/backup-drill.yml. Branch phase-9-dashboard-backup-settings.
- Phase 9 / E3 (ZOS-389): export/import + redaction — `npm run export` /
  `npm run import` (scripts/export.ts, scripts/import.ts; lib
  src/export-import.ts), admin redaction `POST /api/memories/<id>/redact`
  (src/redact.ts, tombstone `[redacted]`), curation + graph filter redacted
  rows, drill legs for roundtrip + redaction. Import preserves UUIDs, never
  updates, re-embeds, no re-judge. Branch phase-9-export-import-e3.
