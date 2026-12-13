# Setup

## 1. Database

Kosha lives in one Postgres with pgvector ≥ 0.8, on devserver:

```bash
ssh zosma@100.98.23.124 'docker run -d --name company-brain-db \
  -e POSTGRES_PASSWORD=brain -e POSTGRES_USER=brain -e POSTGRES_DB=brain \
  -p 100.98.23.124:5435:5432 pgvector/pgvector:0.8.7-pg18-trixie'
```

DSN from any machine on Tailscale: `postgres://brain:brain@100.98.23.124:5435/brain`

## 2. Settings on every machine

In `~/.pi/agent/settings.json`:

```json
{
  "kosha": {
    "dsn": "postgres://brain:brain@100.98.23.124:5435/brain",
    "endpoint": "http://100.73.184.79:8001/v1",
    "llmModel": "zorro-davidau-3.8-flash-next",
    "embeddingModel": "embeddinggemma-2",
    "embeddingDim": 768,
    "self": "arjun",
    "agentNames": ["pm-agent", "research-agent"],
    "decisionEndpoint": "http://100.73.184.79:5040/v1",
    "decisionTimeoutMs": 3000
  }
}
```

`decisionEndpoint` is opt-in: unset (or `""`) disables the decision layer
(validate / judge / rerank) and everything behaves as before. `decisionTimeoutMs`
defaults to 3000 and must be a positive number. Memory content (the new item
and the nearby memories it is compared with) and, on recall, the query plus
the matching memory text are sent to the decision endpoint over plain HTTP.

List real model ids: `curl -s http://100.73.184.79:8001/v1/models`. Get the
embedding dimension from the model itself, not from its name:

```bash
curl -s http://100.73.184.79:8001/v1/embeddings -H 'Content-Type: application/json' \
  -d '{"model":"embeddinggemma-2","input":"dimension probe"}' | jq '.data[0].embedding | length'
```

Env overrides, same names: `KOSHA_DSN`, `KOSHA_ENDPOINT`, `KOSHA_LLM_MODEL`,
`KOSHA_EMBEDDING_MODEL`, `KOSHA_EMBEDDING_DIM`, `KOSHA_SELF`,
`KOSHA_AGENT_NAMES` (comma separated), `KOSHA_GLOBAL_SETTINGS`,
`KOSHA_DECISION_ENDPOINT`, `KOSHA_DECISION_TIMEOUT_MS`.

## 3. Migrate

```bash
npm run migrate
```

`embeddingDim` is baked into the schema. Changing the embedding model to one
with a different dimension needs a fresh table (or an `ALTER TABLE` rewrite)
— decide the model before the first write.

## 4. Install the extension

Point pi at the package (or install from git). The extension entry is
`./extensions/kosha.ts`.

## 5. Seed from existing sessions

```bash
npm run backfill -- --sessions "$HOME/.pi/agent/sessions/**/*.jsonl" \
  --entity arjun --dry-run
```

Drop `--dry-run` once the candidates look right. Run once per machine; all
machines write to the same database.
