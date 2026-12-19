---
title: Setup reference
nav_order: 6
---

## 1. Database

Kosha lives in one Postgres with pgvector ≥ 0.8, on your server host:

```bash
ssh <user>@<your-host> 'docker run -d --name company-brain-db \
  -e POSTGRES_PASSWORD=<password> -e POSTGRES_USER=brain -e POSTGRES_DB=brain \
  -p <your-host>:5435:5432 pgvector/pgvector:0.8.7-pg18-trixie'
```

DSN from any machine on Tailscale: `postgres://brain:<password>@<your-host>:5435/brain`

## 2. Connect pi to the server

Authentication is OAuth: pi discovers the server, registers itself, and stores
the token. There is no DSN and no model config on the client.

```bash
pi mcp add kosha --url https://<server>:8791/api/mcp
pi mcp login kosha
```

Sign in with the Google account that holds your kosha user. On a headless
machine, `pi mcp login kosha` prints a URL: open it anywhere, approve, and paste
the redirected URL back.

The tools arrive as `mcp__kosha__remember`, `mcp__kosha__recall`,
`mcp__kosha__profile` and `mcp__kosha__whoami`. `pi mcp logout kosha` removes
the credentials; the next call asks you to sign in again.

## 3. Admin (server host)

Schema and backfill still run where the database is reachable, with the service
env: `npm run migrate`, `npm run backfill -- --sessions … --entity …`. These are
not agent paths and are not available on client machines.

They read the `kosha` key in `~/.pi/agent/settings.json` (a relative
`.pi/settings.json` wins over it; `KOSHA_GLOBAL_SETTINGS` relocates the global
file) or the same names as env vars: `KOSHA_DSN`, `KOSHA_ENDPOINT`,
`KOSHA_LLM_MODEL`, `KOSHA_EMBEDDING_MODEL`, `KOSHA_EMBEDDING_DIM`,
`KOSHA_SELF`, `KOSHA_AGENT_NAMES` (comma separated), `KOSHA_DECISION_ENDPOINT`,
`KOSHA_DECISION_TIMEOUT_MS`, `KOSHA_RECALL_MIN_SCORE`,
`KOSHA_RECALL_FUSION_WEIGHTS`.

`decisionEndpoint` is opt-in: unset (or `""`) disables the decision layer
(validate / judge / rerank) and everything behaves as before.
`decisionTimeoutMs` defaults to 10000 and must be a positive number. Memory
content (the new item and the nearby memories it is compared with) and, on
recall, the query plus the matching memory text are sent to the decision
endpoint over plain HTTP.

Recall tuning knobs (both optional; unset = defaults): `recallMinScore`
(`KOSHA_RECALL_MIN_SCORE`, integer 0–4, default 2) drops reranked candidates
scoring below the threshold — raising it trades recall for precision. When the
decision endpoint is off, reranking does not run and the knob is inert.
`recallFusionWeights` (`KOSHA_RECALL_FUSION_WEIGHTS`, `"vector,fts"`, default
`"1,1"`) weights the two ranked lists before reciprocal-rank fusion; raising
one list's weight pulls its hits toward the top of the merged ranking.

### Dashboard config (Phase 7)

Admins (`KOSHA_ADMIN_EMAILS`) configure kosha from the dashboard instead of env files:

- **/sources** — data-source config (D1): enable/disable sources, google scopes
  (mailboxes with per-mailbox entity overrides, Drive folders, Chat spaces, chat
  subject), per-source schedule (`on-change` = every worker tick; `cron` = 5-field
  expression, granularity bounded by `KOSHA_WORKER_INTERVAL_MS`), and D0 secret
  storage (same encryption as `npm run sources -- store-key`).
- **/settings** — recall + judge knobs (D2): `recallMinScore`,
  `recallFusionWeights`, `recallRerank`, decision (judge) endpoint. Overrides live
  in the `settings` table and win over file/env config; the web layer merges them
  per request and the worker per tick — effective immediately, no restart. Empty
  or reverted fields fall back to the env value (`""` endpoint disables the
  decision layer). The endpoint is a base URL that includes `/v1` — `decide()`
  appends `/systemone` (`http://host:5040/v1`, not `…/v1/systemone`).

Run `npm run migrate` before starting the worker: `listSources` selects the
`schedule` column, so on a pre-migration DB every tick throws and NO sources
run. The settings lookup itself does fall back to file config.

Secret store (D0): connector and backup credentials are encrypted at rest
(AES-256-GCM) in the `secrets` table under the `KOSHA_SECRETS_KEY` master key
(64 hex chars = 32 bytes). The key is **env-only** — it never goes in
settings files. Read/write through `src/secrets.ts` (`setSecret` / `getSecret`).
DR: keep one offline copy of the master key — after database loss the restore
sidecar needs it to decrypt destination credentials. (The full restore recipe
lands with the Phase 8 backup work; until then the offline key copy plus the
destination credentials are all the sidecar needs.)

Server-side source worker (Phase 6): the `worker` compose service pulls
configured Google/sessions sources on `KOSHA_WORKER_INTERVAL_MS` (default
300000). It needs `KOSHA_SECRETS_KEY` when sources reference stored
credentials. Manage sources with `npm run sources -- ...` — see
[connectors-runbook §Server-side sources](connectors-runbook.md#server-side-sources-worker).

List real model ids: `curl -s http://<gpu-host>:8001/v1/models`. Get the
embedding dimension from the model itself, not from its name:

```bash
curl -s http://<gpu-host>:8001/v1/embeddings -H 'Content-Type: application/json' \
  -d '{"model":"embeddinggemma-2","input":"dimension probe"}' | jq '.data[0].embedding | length'
```

`embeddingDim` is baked into the schema: changing the embedding model to one
with a different dimension needs a fresh table (or an `ALTER TABLE` rewrite) —
decide the model before the first write.

## 4. Session connectors (teammates)

The connectors back up and sync your agent session transcripts (pi, claude code,
opencode) to the server. Engine: `connectors/sync.mjs`; installer:
`connectors/install.sh`. Ops detail lives in `docs/connectors-runbook.md`.

1. Get an upload token on the dashboard `/setup` page (Connect).
2. From a clone of the repo, run:

   ```bash
   KOSHA_URL=https://<server>:8791 KOSHA_UPLOAD_TOKEN=<token> bash connectors/install.sh
   ```

   It writes `~/.config/kosha/sync.json` (0600), copies the engine, and asks
   (on a tty) before backing up everything already on disk.
3. Install the per-harness adapters (the installer prints these lines too):
   - **pi:** `pi install <repo>/connectors/pi`
   - **claude code:** `claude plugin marketplace add zosmaai/kosha && claude plugin install kosha-sync`
   - **opencode:** `cp connectors/opencode/kosha-sync.ts ~/.config/opencode/plugin/kosha-sync.ts`

Env vars:

| Var | Where | Meaning |
|---|---|---|
| `KOSHA_URL` | client | Server base URL, e.g. `https://<server>:8791`. Required by the installer; persisted as `koshaUrl` in `~/.config/kosha/sync.json`. |
| `KOSHA_UPLOAD_TOKEN` | client | Upload token from `/setup`. The installer reads it from the env or prompts on a tty. |
| `KOSHA_SYNC_HOME` | client | Engine state root (test hook); defaults to the home directory. |
| `KOSHA_SYNC_DRY_RUN` | client | Print instead of upload (test hook). |
| `KOSHA_SYNC_DUMP` | client | Write the tarball to this path (test hook). |
| `KOSHA_STAGING_DIR` | server | Nightly-sweep staging root; defaults `~/kosha-staging`. |

Backfill flags for connector staging: `--format pi|claude|opencode` (default
`pi`; the nightly sweep routes each `<entity>/<harness>/` dir to the matching
format) and `--cleanup` (unlink files recorded as processed; files whose
distillation failed stay and retry on the next run).

## 5. Backup / restore

See [docs/backup.md](backup.md): sidecar WAL streaming, on-demand backups via
the control API, whole-cluster PITR restore, DR + cutover runbooks, drill.
