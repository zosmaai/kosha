CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS entities (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text NOT NULL CHECK (kind IN ('human', 'agent')),
  name       text NOT NULL UNIQUE,
  bio        text NOT NULL DEFAULT '',
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'restricted')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memories (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id     uuid NOT NULL REFERENCES entities(id),
  category      text NOT NULL CHECK (category IN ('fact', 'lesson', 'howto')),
  content       text NOT NULL,
  content_hash  text,
  tsv           tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
  embedding     vector(__DIM__) NOT NULL,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded')),
  superseded_by uuid REFERENCES memories(id),
  provenance    jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS memories_hnsw  ON memories USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS memories_fts   ON memories USING gin (tsv);
CREATE INDEX IF NOT EXISTS memories_scope ON memories (entity_id, category, status);

-- Agent tokens (session upload spec 2026-12-14). TOKEN for the bearer-authenticated API (MCP + REST). Hashed at rest.
CREATE TABLE IF NOT EXISTS agent_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  token_hash   text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  last_used_at timestamptz
);

CREATE INDEX IF NOT EXISTS agent_tokens_user ON agent_tokens (user_id);

-- Per-file backfill state: which session files an entity has already processed.
-- Keyed by content hash so renames/moves don't double-process; failed files stay
-- reprocessable. Counts are per-processing-run evidence of what a file yielded.
CREATE TABLE IF NOT EXISTS backfilled_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id    uuid NOT NULL REFERENCES entities(id),
  sha256       text NOT NULL,
  path         text NOT NULL,
  session_id   text,
  inserted     integer NOT NULL DEFAULT 0,
  superseded   integer NOT NULL DEFAULT 0,
  duplicate    integer NOT NULL DEFAULT 0,
  rejected     integer NOT NULL DEFAULT 0,
  failed       boolean NOT NULL DEFAULT false,
  processed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entity_id, sha256)
);

-- Link edges (Phase 3 / B1): related = memory→memory; derives-from =
-- memory→source packet (backfilled_files row). Supersession stays the
-- memories.superseded_by column — single source of truth, no supersedes edge.
CREATE TABLE IF NOT EXISTS memory_edges (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_id      uuid NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  to_memory_id uuid REFERENCES memories(id) ON DELETE CASCADE,
  to_packet_id uuid REFERENCES backfilled_files(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('related', 'derives-from')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((to_memory_id IS NULL) <> (to_packet_id IS NULL)),
  CHECK ((kind = 'related') = (to_memory_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS memory_edges_from ON memory_edges (from_id);
CREATE INDEX IF NOT EXISTS memory_edges_to_memory ON memory_edges (to_memory_id);
CREATE INDEX IF NOT EXISTS memory_edges_to_packet ON memory_edges (to_packet_id);
-- Idempotent edge emission: retries must not double-insert.
CREATE UNIQUE INDEX IF NOT EXISTS memory_edges_related_uniq ON memory_edges (from_id, to_memory_id) WHERE kind = 'related';
CREATE UNIQUE INDEX IF NOT EXISTS memory_edges_derives_uniq ON memory_edges (from_id, to_packet_id) WHERE kind = 'derives-from';

-- Encrypted secret/config store (Phase 5 / D0). Values are AES-256-GCM
-- envelopes (base64) under the KOSHA_SECRETS_KEY master key — env-only, never
-- in config files. Consumers (config API/CLI, backup sidecar) land in later
-- phases; the table and accessors are the D0 deliverable.
CREATE TABLE IF NOT EXISTS secrets (
  name       text PRIMARY KEY,
  blob       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Declarative source instances (Phase 6 / C2+C3): adapter type + entity +
-- scope config. Secret material never lives here — `secret` names a D0 row
-- (src/secrets.ts). cursor carries per-adapter incremental state; the worker
-- advances it only after a clean pass (failed items retry via the
-- backfilled_files sha dedupe, same rule as backfill).
CREATE TABLE IF NOT EXISTS sources (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  adapter     text NOT NULL,
  entity      text NOT NULL,
  config      jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret      text,
  enabled     boolean NOT NULL DEFAULT false,
  schedule    jsonb NOT NULL DEFAULT '{"mode":"on-change"}'::jsonb,
  cursor      jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_run_at timestamptz,
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sources_enabled ON sources (enabled) WHERE enabled;

-- Runtime settings overrides (Phase 7 / D2): admin-tunable knobs in the DB
-- instead of env files. The web layer merges them over file config per
-- request; the worker per tick. Env stays the default — a missing row falls back.
CREATE TABLE IF NOT EXISTS settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Filtered HNSW search (active-only, per entity) keeps scanning until it has k rows.
-- Applies to new connections; the kosha user is the database owner and superuser.
DO $$ BEGIN
  EXECUTE format('ALTER DATABASE %I SET hnsw.iterative_scan = relaxed_order', current_database());
END $$;

-- Live capture queue (ZOS-397): raw turns awaiting async distill/validate/remember.
-- Transient machinery, not memory: completed rows are deleted; failed rows stay for inspection.
CREATE TABLE IF NOT EXISTS capture_queue (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity      text NOT NULL,
  provenance  jsonb NOT NULL,
  turns       jsonb NOT NULL,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'failed')),
  attempts    integer NOT NULL DEFAULT 0,
  claimed_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS capture_queue_pending ON capture_queue (created_at) WHERE status <> 'failed';
