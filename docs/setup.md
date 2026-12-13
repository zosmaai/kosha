# Setup

## 1. Database

Kosha lives in one Postgres with pgvector ≥ 0.8, on devserver:

```bash
ssh zosma@100.98.23.124 'docker run -d --name company-brain-db \
  -e POSTGRES_PASSWORD=brain -e POSTGRES_USER=brain -e POSTGRES_DB=brain \
  -p 100.98.23.124:5435:5432 pgvector/pgvector:0.8.7-pg18-trixie'
```

DSN from any machine on Tailscale: `postgres://brain:brain@100.98.23.124:5435/brain`

## 2. Connect pi to the server

Authentication is OAuth: pi discovers the server, registers itself, and stores
the token. There is no DSN and no model config on the client.

```bash
pi mcp add kosha --url https://devserver.tail3ff43a.ts.net:8791/api/mcp
pi mcp login kosha
```

Sign in with the Google account that holds your kosha user. On a headless
machine, `pi mcp login kosha` prints a URL: open it anywhere, approve, and paste
the redirected URL back.

The tools arrive as `mcp__kosha__remember`, `mcp__kosha__recall`,
`mcp__kosha__profile` and `mcp__kosha__whoami`. `pi mcp logout kosha` removes
the credentials; the next call asks you to sign in again.

## 3. Admin (devserver only)

Schema and backfill still run where the database is reachable, with the service
env: `npm run migrate`, `npm run backfill -- --sessions … --entity …`. These are
not agent paths and are not available on client machines.

They read the `kosha` key in `~/.pi/agent/settings.json` (a relative
`.pi/settings.json` wins over it; `KOSHA_GLOBAL_SETTINGS` relocates the global
file) or the same names as env vars: `KOSHA_DSN`, `KOSHA_ENDPOINT`,
`KOSHA_LLM_MODEL`, `KOSHA_EMBEDDING_MODEL`, `KOSHA_EMBEDDING_DIM`,
`KOSHA_SELF`, `KOSHA_AGENT_NAMES` (comma separated), `KOSHA_DECISION_ENDPOINT`,
`KOSHA_DECISION_TIMEOUT_MS`.

`decisionEndpoint` is opt-in: unset (or `""`) disables the decision layer
(validate / judge / rerank) and everything behaves as before.
`decisionTimeoutMs` defaults to 3000 and must be a positive number. Memory
content (the new item and the nearby memories it is compared with) and, on
recall, the query plus the matching memory text are sent to the decision
endpoint over plain HTTP.

List real model ids: `curl -s http://100.73.184.79:8001/v1/models`. Get the
embedding dimension from the model itself, not from its name:

```bash
curl -s http://100.73.184.79:8001/v1/embeddings -H 'Content-Type: application/json' \
  -d '{"model":"embeddinggemma-2","input":"dimension probe"}' | jq '.data[0].embedding | length'
```

`embeddingDim` is baked into the schema: changing the embedding model to one
with a different dimension needs a fresh table (or an `ALTER TABLE` rewrite) —
decide the model before the first write.
