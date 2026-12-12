# AGENTS.md

Guidance for agents working in this repo. Keep this file lean; deep infra facts
live in [CONTEXT.md](CONTEXT.md).

## What this is

`kosha` is the company's curated memory: humans and agents as equal entities,
one Postgres store, three tools (`kosha_remember`, `kosha_recall`,
`kosha_profile`). Harness-neutral — pi is the reference client, not the only one.

## Invariants (do not break)

- **Curated, not a firehose.** Only durable, reusable knowledge is stored.
  Never write raw transcripts or routine progress.
- **Three categories only:** `fact`, `lesson`, `howto`.
- **Supersession, not deletion.** A correction marks the old memory
  `superseded_at` + `superseded_by`; recall returns only current entries.
- **Recall never fails a task.** The tools are best-effort; a DB/LLM error must
  not block the agent's main work.
- **Model ids are never assumed.** The endpoint serves a moving set of models;
  list them (`/v1/models`) and configure explicitly.

## Layout

- `src/` — config, db schema, embedder, llm judge, remember/recall/profile.
- `extensions/kosha.ts` — the pi extension (tool registration).
- `scripts/` — `migrate.ts` (DDL), `backfill.ts` (mine session JSONL).
- `viewer/` — localhost 3D graph viewer (beyond MVP scope).
- `tests/` — unit tests, no database required.

## Commands

```bash
npm test              # vitest, no DB needed
npm run typecheck
npm run migrate       # apply DDL (needs KOSHA_DSN)
npm run backfill -- --sessions '<glob>' --entity <name>
npm run viewer        # http://127.0.0.1:8791
```

## Conventions

- Config key `kosha` in `~/.pi/agent/settings.json`, overridable by `KOSHA_*`
  env vars. See [docs/setup.md](docs/setup.md).
- DRY, YAGNI, TDD. One memory = one test where the logic is non-trivial.
