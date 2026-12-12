# kosha

**कोश** (Sanskrit): a treasury, a repository, a sheath of knowledge. This is
the company's memory — one curated store that every agent (and person) draws
from and writes back to.

Harness-neutral by design: **pi is just one client.** The core is a Postgres
store plus a thin write/read path; any harness can talk to it. The reference
client today is a pi extension.

## What it stores

Only durable, reusable knowledge — never a transcript firehose. Every memory is
tagged with one of three categories:

- `fact` — durable facts, preferences, how things are done here
- `lesson` — a mistake that was made, and what not to do
- `howto` — a procedure that was done and corrected, so the next agent doesn't
  redo the correction

Writes are agent-initiated and curated: a quality gate decides what is worth
keeping. When knowledge is corrected, the old entry is marked **superseded** and
linked to its replacement; recall always returns the current version.

## Memory model

- **Entity** — a human or an agent. Entities are equal: an agent's memory is a
  first-class profile, not an appendage to a person.
- **Memory** — one curated item with category, content, embedding, full-text
  index, provenance (session / model / machine), and validity window.
- **Profile** — everything known about one entity, per category.

## Tools (pi client)

| Tool | Purpose |
|---|---|
| `kosha_remember` | Store one memory (deduped and supersession-checked) |
| `kosha_recall` | Hybrid vector + full-text search over the whole kosha |
| `kosha_profile` | Everything known about one person or agent |

## Architecture

Three thin pieces, no graph DB, no queues:

1. **Postgres + pgvector** — the single store. Embeddings for semantic search,
   built-in FTS for exact terms, combined with reciprocal-rank fusion.
2. **pi extension** (`extensions/kosha.ts`) — registers the three tools.
3. **Backfill script** — mines existing session JSONL through the same write
   path, so prior work seeds the brain.

LLM calls (supersede/duplicate judgement, backfill distillation) and embeddings
go to an OpenAI-compatible endpoint (llama-swap on local GPUs). Model ids are
never assumed — configured explicitly. See [CONTEXT.md](CONTEXT.md).

## Setup

See [docs/setup.md](docs/setup.md).

## Viewer

A 3D browser view of the kosha: entities and memories as nodes, category
colours, supersession edges. A localhost-only Node server (`viewer/server.ts`)
serves JSON from Postgres; the DSN stays server-side and embeddings are never
sent to the browser. *(Beyond the original MVP scope — added on request.)*

```bash
npm run viewer    # http://127.0.0.1:8791 — DSN from KOSHA_DSN or settings
```

## Development

```bash
npm install
npm test          # unit tests, no database needed
npm run typecheck
```

See [AGENTS.md](AGENTS.md) for agent guidance and [CONTEXT.md](CONTEXT.md) for
infrastructure facts.
