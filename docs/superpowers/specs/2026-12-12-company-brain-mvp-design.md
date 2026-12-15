# Company Brain MVP Design

**Date:** 2026-12-12
**Status:** Approved (design), spec reviewed
**Package:** `pi-company-brain` (new)

## Problem

Everyone and every agent at the company runs pi. Sessions accumulate per
machine and nothing is shared: an agent that learns how accounting handles
something, or which mistakes were made on a task, takes that knowledge to
the grave of its session. Existing local tools (`pi-llm-wiki`, `pi-sessions`)
are per-machine and hobby-grade. We need one centralised, curated memory —
a "company brain" — that agents and people can query across the whole
company.

## Requirements (from brainstorming, 2026-12-12)

1. **Low infra overhead.** One Postgres database. No new services, no graph
   DB, no queues.
2. **Curated, not a firehose.** The system must NOT capture everything.
   Only durable, reusable knowledge is stored, gated by a quality bar.
3. **Profile-based memory per entity.** Entities are humans and agents.
   Memory categories:
   - `fact` — durable facts, preferences, "how things are done here"
   - `lesson` — mistakes, what not to do
   - `howto` — procedures already done-and-corrected, so the next agent
     does not redo the correction
4. **Supersession.** When something is corrected, the old entry is marked
   superseded and linked; recall always returns the current version.
5. **Backfill.** Existing pi sessions can be mined to seed the brain.
6. **Per-entity profile view.** "The PM agent knows his facts" —
   everything a given person/agent has accumulated.

## Non-goals (deferred, not built in MVP)

- Channels/projects as entities (MVP: humans + agents only)
- ACLs / visibility scoping (MVP: company-open — see Decisions)
- Automatic session-end capture (MVP: agent-initiated only)
- Work-log / history category (provenance already records session context)
- Entity relationship graph, temporal graph queries
- Web UI

## Architecture

Three pieces, all thin:

1. **Postgres + pgvector** — the single store.
2. **`pi-company-brain` pi extension** (TypeScript) — three tools:
   `brain_remember`, `brain_recall`, `brain_profile`.
3. **Backfill script** — mines existing session JSONL files through the
   same write path.

LLM calls (supersede/duplicate judgement, backfill distillation) and
embeddings go to an OpenAI-compatible endpoint — in practice llama-swap on
`cachyos:8001` (local GPUs, no marginal cost). Model ids are not assumed;
configured explicitly.

## Data model

```sql
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE entities (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text NOT NULL CHECK (kind IN ('human', 'agent')),
  name       text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memories (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id      uuid NOT NULL REFERENCES entities(id),
  category       text NOT NULL CHECK (category IN ('fact', 'lesson', 'howto')),
  content        text NOT NULL,
  tsv            tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
  embedding      vector(:dim) NOT NULL,   -- :dim fixed at migration time from configured embedding model
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded')),
  superseded_by  uuid REFERENCES memories(id),
  provenance     jsonb NOT NULL,          -- {session_id, machine, cwd, model, dedup}
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX memories_hnsw  ON memories USING hnsw (embedding vector_cosine_ops);
CREATE INDEX memories_fts   ON memories USING gin (tsv);
CREATE INDEX memories_scope ON memories (entity_id, category, status);
```

Schema is applied by a migration script (`scripts/migrate.ts`) that reads
the configured embedding model's dimension and substitutes `:dim`.

## Tools

### `brain_remember(category, content, entity?)`

Gated write path. The agent is the quality gate: the tool description tells
the agent to remember durable facts, corrections, mistakes and procedures,
and NOT to remember routine/transient session content.

1. Resolve entity: `entity` defaults to config `self`. Names are
   normalised (trimmed, lowercased) before lookup. Create if missing
   (`kind` inferred from `agentNames`, default `human`; overridable via
   optional `kind` argument).
2. Embed `content`; prefetch top 8 similar **active** memories **of the
   same entity** by cosine similarity. Dedupe and supersession are
   per-entity: one entity's memory never supersedes or dedupes another's.
   If embedding fails, return an error (same as DB unreachable).
   Duplicate verdict returns the most similar matching candidate's id.
3. One LLM call with the candidates and the new content. Verdict:
   - **duplicate** → no-op, return existing id
   - **supersede** → list of existing ids this content corrects/replaces
   - **insert** → new knowledge
4. On supersede: ids not among the 8 candidates are dropped. In one
   transaction, insert the new row and `UPDATE ... SET status='superseded',
   superseded_by=<new id> WHERE id = ANY(ids) AND status='active'`.
5. Provenance attached automatically from pi session context:
   `session_id`, machine hostname, cwd, model. (Backfill takes these from
   the session JSONL instead; `machine` is the host running the script.)
6. Returns `{action: inserted|duplicate|superseded, id, superseded_ids}`.

### `brain_recall(query, entity?, category?, limit=10)`

Hybrid retrieval, active rows only:

1. Embed query; vector search top 50 (cosine) + FTS top 50 on `tsv`
   (`websearch_to_tsquery`). `status='active'` and the optional
   `entity` / `category` filters are `WHERE` clauses inside **both**
   searches, before fusion. If embedding fails, FTS-only.
2. Reciprocal rank fusion (k=60) of the two lists.
3. Return up to `limit` entries: content, category, entity name,
   `created_at`, provenance session id.

### `brain_profile(entity, category?)`

All active entries for the entity, grouped by category, newest first.
Hard cap 200 entries; response notes truncation.

## Backfill

`scripts/backfill.ts --sessions <glob> --entity <name> [--dry-run]`

- Each pi session belongs to exactly one entity (the person/agent who ran
  it); `--entity` is required and applies to all sessions given.
- Session JSONL turned into candidate memories by an LLM using the same
  category definitions and quality bar as `brain_remember`, processed in
  ~20k-token batches per session.
- Candidates go through the same insert path (embed → prefetch → LLM
  verdict → insert/supersede) so backfilled entries dedupe against live
  ones and vice versa.
- `--dry-run` prints candidates without writing.
- Per-session try/catch: a failed session is reported and skipped; summary
  at the end (inserted / superseded / duplicate / failed counts).
- Rate-limited against the configured endpoint.
- Run once per machine against that machine's session directory; all
  machines write to the same database.

## Configuration

Extension config (pi settings, `pi-company-brain` key), same shape on every
machine:

```json
{
  "dsn": "postgres://...",
  "endpoint": "http://<cachyos-tailnet-ip>:8001/v1",
  "llmModel": "<id from /v1/models>",
  "embeddingModel": "<id>",
  "embeddingDim": 1024,
  "self": "arjun",
  "agentNames": ["pm-agent", "..."]
}
```

`self` is the default entity for live writes on this machine/user.
`agentNames` drives `kind` inference in `brain_remember` and backfill.
Requires pgvector >= 0.8 (`hnsw.iterative_scan`) so filtered vector
search still returns enough rows once many memories are superseded.

## Error handling

- **DB unreachable:** tools return an error message; the agent session
  continues. Memory is best-effort and must never block or fail a task.
- **LLM verdict call fails (remember/backfill):** fail open — insert
  without dedupe judgement, mark `provenance.dedup = "skipped"`. Losing a
  memory is worse than storing a possible duplicate.
- **Backfill session failure:** skip, log, continue; summary counts.

## Testing

- Migration smoke test against a local Postgres (schema applies, indexes
  exist).
- Unit tests with fake embedder + fake LLM endpoint: RRF fusion ordering,
  duplicate/supersede/insert verdict handling, supersession linking.
- One end-to-end: `brain_remember` → `brain_recall` finds it → remember a
  corrected version → old entry superseded, recall returns the new one.

## Success criteria

After one week of real use:

- `brain_recall` answers in-session questions like "how does accounting
  handle X here" and "what mistakes did we make on Y" with correct,
  current entries.
- Every actively working entity has a growing `brain_profile`.
- Backfill has seeded the brain from existing sessions on each machine.

## Decisions & rationale

- **Postgres over Graphiti/Zep:** Graphiti is the best technical fit for
  relationship-rich temporal memory, but requires operating a graph DB and
  a Python service — infra overhead explicitly rejected. Mem0's OSS lacks
  graph + validity windows (platform-only, paid). Supermemory self-host is
  a closed binary capped at 10k docs. Letta/LangMem are ecosystem
  mismatches (pi is not LangChain; Letta is a competing harness).
- **Company-open visibility for MVP:** scoping is painful to retrofit and
  the point of a company brain is shared knowledge. Revisit (add ACLs) if
  sensitive content actually lands in `lesson` entries.
- **Agent-initiated writes:** the agent already runs the distillation
  judgement in its head; a session-end worker would be new infra for the
  same output. Auto-capture is a deferred increment.
- **Hybrid vector+FTS recall:** pgvector + built-in FTS needs zero extra
  services and covers semantic and exact-term queries.
