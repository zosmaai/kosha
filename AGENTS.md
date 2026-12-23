# AGENTS.md

Guidance for agents working in this repo. Keep this file lean; deep infra facts
live in [CONTEXT.md](CONTEXT.md).

## What this is

`kosha` is the company's curated memory: humans and agents as equal entities,
one Postgres store, four tools (`whoami`, `recall`, `remember`, `profile`)
served over MCP. Harness-neutral — pi is the reference client, not the only one.

## Invariants (do not break)

- **Curated, not a firehose.** Only durable, reusable knowledge is stored.
  Never write raw transcripts or routine progress.
- **Three categories only:** `fact`, `lesson`, `howto`.
- **Supersession, not deletion.** A correction marks the old memory
  `superseded_at` + `superseded_by`; recall returns only current entries.
- **Reads are governed when enabled.** With the `accessControl` settings row
  on, members see their own entity + `public` entities only; admins
  (`KOSHA_ADMIN_EMAILS`, strict — unset means no admins) see everything. The
  write invariant above is unchanged.
- **`entity` is whose memory it is; `by` is the caller.** Any authenticated
  agent may write to any entity's memory — that breadth is deliberate, and
  `by` on the provenance is the audit trail.
- **Recall never fails a task.** The tools are best-effort; a DB/LLM error must
  not block the agent's main work.
- **Model ids are never assumed.** The endpoint serves a moving set of models;
  list them (`/v1/models`) and configure explicitly.

## Layout

- `src/` — config, db schema, embedder, llm judge, remember/recall/profile.
- `connectors/` — session sync engine (`sync.mjs`), installer, per-harness adapters; runbook `docs/connectors-runbook.md`.
- `web/src/lib/mcp-tools.ts` — the four MCP tools served at /api/mcp.
- `scripts/` — `migrate.ts` (DDL), `backfill.ts` (mine session JSONL).
- `tests/` — unit tests, no database required.

## Commands

```bash
npm test              # vitest, no DB needed
npm run typecheck
npm run migrate       # apply DDL (needs KOSHA_DSN)
npm run backfill -- --sessions '<glob>' --entity <name>
```

## Company memory

Before deciding where work runs (machine, deployment, rendering) or how the
company does something established, recall from company memory first:

```bash
node ~/.config/kosha/sync.mjs recall --query "<what you need>"
```

Write durable outcomes back with the `remember` MCP tool (or
`sync.mjs capture` for session turns). Never store raw transcripts.

## Conventions

- Config key `kosha` in `~/.pi/agent/settings.json`, overridable by `KOSHA_*`
  env vars. See [docs/setup.md](docs/setup.md).
- DRY, YAGNI, TDD. One memory = one test where the logic is non-trivial.
