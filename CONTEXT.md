# CONTEXT.md

On-demand infrastructure facts for `kosha`. Load this only when a task needs it.
This is machine/deployment detail, not design — design lives in
`docs/superpowers/specs/`.

## Database

- **Host:** devserver (`zosma@devserver`, Tailscale `100.98.23.124`).
- **Container:** Docker `company-brain-db`, `postgres:16-alpine`, port `5432`.
  (Named `company-brain-db` at creation; the repo docs use `kosha-db` as the
  intended name going forward.)
- **Database / user:** `company_brain` / `zosma`, trust auth on the Docker
  network — **no password**.
- **DSN:** `postgres://zosma@100.98.23.124:5432/company_brain`, supplied via the
  `KOSHA_DSN` env var (never committed). Reachable from omarchy over Tailscale.
- **Schema:** applied by `npm run migrate` (`scripts/migrate.ts`). Tables:
  `entities`, `memories`, plus pgvector + FTS indexes.

## LLM + embeddings

- **Endpoint:** llama-swap on cachyos (`100.73.184.79:8001`), OpenAI-compatible,
  no auth. Also `devserver:8001` with a different model set — do not mix.
- **Model ids are not stable.** List them:
  `curl -s http://100.73.184.79:8001/v1/models`. Configure
  `KOSHA_LLM_MODEL` / `KOSHA_EMBEDDING_MODEL` explicitly.
- **Embeddings:** `qwen3-embedding-8b`, dim `4096` (`KOSHA_EMBEDDING_DIM`).

## Configuration

- Settings key `kosha` in `~/.pi/agent/settings.json`, merged under
  `KOSHA_*` env overrides (`KOSHA_GLOBAL_SETTINGS` relocates the settings file).
- Env: `KOSHA_DSN`, `KOSHA_ENDPOINT`, `KOSHA_LLM_MODEL`,
  `KOSHA_EMBEDDING_MODEL`, `KOSHA_EMBEDDING_DIM`, `KOSHA_SELF`,
  `KOSHA_AGENT_NAMES`, `KOSHA_VIEWER_PORT`.
- `KOSHA_SELF` identifies the calling entity (agent name / person).

## Backfill

- Source: pi session logs at `~/.pi/agent/sessions/**/*.jsonl`.
- Run: `npm run backfill -- --sessions '<glob>' --entity <name> [--dry-run]`.
  Distils each session through the same write path as `kosha_remember`.
- State/logs are written under `~/.local/state/` (the in-flight run used
  `~/.local/state/pi-company-brain/` before the rename).

## Viewer

- `npm run viewer` → `http://127.0.0.1:8791` (port via `KOSHA_VIEWER_PORT`).
- Localhost-only by design; the DSN stays server-side, embeddings never reach
  the browser. Polls `/api/graph` every 60s.
