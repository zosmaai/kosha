CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS entities (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text NOT NULL CHECK (kind IN ('human', 'agent')),
  name       text NOT NULL UNIQUE,
  bio        text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memories (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id     uuid NOT NULL REFERENCES entities(id),
  category      text NOT NULL CHECK (category IN ('fact', 'lesson', 'howto')),
  content       text NOT NULL,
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

-- Filtered HNSW search (active-only, per entity) keeps scanning until it has k rows.
-- Applies to new connections; the kosha user is the database owner and superuser.
DO $$ BEGIN
  EXECUTE format('ALTER DATABASE %I SET hnsw.iterative_scan = relaxed_order', current_database());
END $$;
