# CONTEXT.md

On-demand infrastructure facts for `kosha`. Load this only when a task needs it.
This is machine/deployment detail, not design — design lives in
`docs/superpowers/specs/`.

## Database

- **Host:** devserver (`zosma@devserver`, Tailscale `100.98.23.124`).
- **Container:** Docker `company-brain-db`, `pgvector/pgvector:0.8.7-pg18-trixie`,
  port `5435`.
- **Database / user:** `brain` / `brain`, password `brain`.
- **DSN:** `postgres://brain:brain@100.98.23.124:5435/brain`, supplied via the
  `KOSHA_DSN` env var (never committed). Reachable from omarchy over Tailscale.
- **Schema:** applied by `npm run migrate` (`scripts/migrate.ts`). Tables:
  `entities`, `memories`, plus pgvector + FTS indexes.

## LLM + embeddings

- **Endpoint:** llama-swap on cachyos (`100.73.184.79:8001`), OpenAI-compatible,
  no auth. Also `devserver:8001` with a different model set — do not mix.
- **Model ids are not stable.** List them:
  `curl -s http://100.73.184.79:8001/v1/models`. Configure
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

## Decision layer

- Model: `drex-max-v1` on cachyos (`100.73.184.79:5040`), `POST /v1/systemone`.
- Opt-in via `decisionEndpoint`; unset or `""` disables validate/judge/rerank
  entirely. `decisionTimeoutMs` defaults to 3000, positive number enforced.
- `decide()` calls are guarded by a 60 s in-process circuit breaker after any
  failure. See `docs/superpowers/specs/2026-12-13-kosha-decision-layer-design.md`.

## Backfill

- Source: pi session logs at `~/.pi/agent/sessions/**/*.jsonl`.
- Run: `npm run backfill -- --sessions '<glob>' --entity <name> [--dry-run]`.
  Distils each session through the same write path as the MCP `remember` tool.
- State/logs are written under `~/.local/state/` (the in-flight run used
  `~/.local/state/pi-company-brain/` before the rename).
