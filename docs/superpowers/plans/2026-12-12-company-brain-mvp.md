# Company Brain MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `pi-company-brain` — one Postgres-backed, curated memory of humans and agents, with `brain_remember` / `brain_recall` / `brain_profile` pi tools and a backfill CLI that seeds it from existing session JSONL.

**Architecture:** Thin TypeScript library (`src/`) wrapping `pg`, an OpenAI-compatible endpoint (llama-swap on cachyos:8001) for embeddings and duplicate/supersede judgement, plus a pi extension (`extensions/company-brain.ts`) that registers three tools. Pure logic (verdict parsing, reciprocal rank fusion, session parsing) is separated from SQL and I/O so it is unit-testable without a database.

**Tech Stack:** TypeScript (ESM, `moduleResolution: bundler`, `.js` import specifiers), Node 24+, `pg` (node-postgres), PostgreSQL 18 + pgvector 0.8, `typebox`, `vitest`, `tsx` for CLI scripts, `@earendil-works/pi-coding-agent` extension API.

**Roadmap:** None (single-phase MVP)

**Phase:** Single-plan implementation

**Spec:** `docs/superpowers/specs/2026-12-12-company-brain-mvp-design.md`

---

## File Structure

| Path | Responsibility |
|---|---|
| `package.json` | Package metadata, pi extension entry, scripts, deps |
| `tsconfig.json` | Type-check config (no emit, bundler resolution) |
| `vitest.config.ts` | Test discovery (`tests/**/*.test.ts`) |
| `src/types.ts` | `Category`, `MemoryRow`, shared types |
| `src/config.ts` | Read namespaced `settings.json` + env overrides → `BrainConfig` |
| `src/schema.sql` | DDL with `__DIM__` placeholder |
| `src/migrate.ts` | `schemaSql(dim)` + `applySchema(db, dim)` |
| `src/db.ts` | `Db` interface, `createDb(dsn)` pool wrapper, `vectorLiteral()` |
| `src/entities.ts` | `normalizeName()`, `resolveEntity()` |
| `src/rrf.ts` | `reciprocalRankFusion()` — pure |
| `src/embed.ts` | `createEmbedder(cfg)` |
| `src/llm.ts` | `parseVerdict()`, `parseCandidates()`, `createJudge()`, `createDistiller()` |
| `src/remember.ts` | Gated write path |
| `src/recall.ts` | Hybrid vector+FTS recall |
| `src/profile.ts` | Per-entity profile view |
| `src/session.ts` | `parseSessionFile()`, `chunkText()` — pure |
| `extensions/company-brain.ts` | pi extension: registers the three tools |
| `scripts/migrate.ts` | CLI: apply schema |
| `scripts/backfill.ts` | CLI: mine session JSONL into the brain |
| `tests/fakes.ts` | `FakeDb`, fake fetch helpers |
| `tests/*.test.ts` | One test file per unit |

Everything is new; the repo currently holds only `docs/`.

---

## Task 1: Package scaffold and config loader

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `src/types.ts`
- Create: `src/config.ts`
- Test: `tests/config.test.ts`

- [ ] **Step 1: Create the scaffold files**

`package.json`:

```json
{
  "name": "pi-company-brain",
  "version": "0.1.0",
  "type": "module",
  "description": "Centralised, curated company memory for pi — humans and agents, one Postgres",
  "license": "MIT",
  "engines": { "node": ">=24" },
  "pi": {
    "extensions": ["./extensions/company-brain.ts"]
  },
  "scripts": {
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "test:watch": "vitest",
    "migrate": "tsx scripts/migrate.ts",
    "backfill": "tsx scripts/backfill.ts"
  },
  "dependencies": {
    "pg": "^8.16.0"
  },
  "devDependencies": {
    "@earendil-works/pi-coding-agent": "^1.8.0",
    "@types/node": "^24.13.3",
    "@types/pg": "^8.15.5",
    "tsx": "^4.20.6",
    "typebox": "1.3.27",
    "typescript": "^5.9.3",
    "vitest": "^4.1.12"
  },
  "peerDependencies": {
    "@earendil-works/pi-coding-agent": "*",
    "typebox": "*"
  }
}
```

`tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022"],
    "types": ["node"],
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "noEmit": true,
    "isolatedModules": true
  },
  "include": ["src/**/*.ts", "extensions/**/*.ts", "scripts/**/*.ts", "tests/**/*.ts"]
}
```

`vitest.config.ts`:

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 20_000,
  },
});
```

`src/types.ts`:

```ts
export type Category = "fact" | "lesson" | "howto";
export const CATEGORIES: readonly Category[] = ["fact", "lesson", "howto"];

/** A memory as returned to the model. */
export interface MemoryHit {
  id: string;
  category: Category;
  content: string;
  entity: string;
  created_at: string;
  provenance: Record<string, unknown>;
}
```

Run: `npm install`
Expected: `node_modules/` created, no errors.

- [ ] **Step 2: Write the failing test**

`tests/config.test.ts`:

```ts
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

function project(settings: unknown): string {
  const cwd = mkdtempSync(join(tmpdir(), "brain-cfg-"));
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify(settings));
  return cwd;
}

function globalSettings(settings: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "brain-global-"));
  const file = join(dir, "settings.json");
  writeFileSync(file, JSON.stringify(settings));
  return file;
}

const base = {
  dsn: "postgres://global/db",
  endpoint: "http://global:8001/v1",
  llmModel: "global-llm",
  embeddingModel: "global-embed",
  embeddingDim: 1024,
  self: "global-self",
  agentNames: ["pm-agent"],
};

describe("loadConfig", () => {
  it("reads the pi-company-brain namespace from settings.json", () => {
    const cwd = project({ "pi-company-brain": base });
    const cfg = loadConfig(cwd, { BRAIN_GLOBAL_SETTINGS: globalSettings({}) });
    expect(cfg.dsn).toBe("postgres://global/db");
    expect(cfg.agentNames).toEqual(["pm-agent"]);
  });

  it("lets project settings override global settings key by key", () => {
    const cwd = project({ "pi-company-brain": { ...base, self: "project-self" } });
    const cfg = loadConfig(cwd, { BRAIN_GLOBAL_SETTINGS: globalSettings({}) });
    expect(cfg.self).toBe("project-self");
    expect(cfg.llmModel).toBe("global-llm");
  });

  it("lets env vars override settings files", () => {
    const cwd = project({ "pi-company-brain": base });
    const cfg = loadConfig(cwd, {
      BRAIN_GLOBAL_SETTINGS: globalSettings({}),
      BRAIN_SELF: "env-self",
      BRAIN_EMBEDDING_DIM: "768",
      BRAIN_AGENT_NAMES: "pm-agent,research-agent",
    });
    expect(cfg.self).toBe("env-self");
    expect(cfg.embeddingDim).toBe(768);
    expect(cfg.agentNames).toEqual(["pm-agent", "research-agent"]);
  });

  it("throws naming every missing required key", () => {
    const cwd = project({ "pi-company-brain": { dsn: "postgres://x/db" } });
    expect(() => loadConfig(cwd, { BRAIN_GLOBAL_SETTINGS: globalSettings({}) })).toThrow(
      /endpoint.*llmModel.*embeddingModel.*embeddingDim.*self/s,
    );
  });

  it("rejects a non-positive embeddingDim", () => {
    const cwd = project({ "pi-company-brain": { ...base, embeddingDim: 0 } });
    expect(() => loadConfig(cwd, { BRAIN_GLOBAL_SETTINGS: globalSettings({}) })).toThrow(
      /embeddingDim/,
    );
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/config.test.ts`
Expected: FAIL — `Failed to resolve import "../src/config.js"`.

- [ ] **Step 4: Write the implementation**

`src/config.ts`:

```ts
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface BrainConfig {
  dsn: string;
  endpoint: string;
  llmModel: string;
  embeddingModel: string;
  embeddingDim: number;
  self: string;
  agentNames: string[];
}

export const CONFIG_KEY = "pi-company-brain";

const REQUIRED = [
  "dsn",
  "endpoint",
  "llmModel",
  "embeddingModel",
  "embeddingDim",
  "self",
] as const;

/** Global settings first, then project settings — later files win. */
function settingsFiles(cwd: string, env: NodeJS.ProcessEnv): string[] {
  const global =
    env.BRAIN_GLOBAL_SETTINGS ?? join(homedir(), ".pi", "agent", "settings.json");
  return [global, join(cwd, ".pi", "settings.json")];
}

function readNamespace(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const section = parsed[CONFIG_KEY];
    return section && typeof section === "object" ? (section as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function loadConfig(cwd: string, env: NodeJS.ProcessEnv = process.env): BrainConfig {
  const merged: Record<string, unknown> = {};
  for (const file of settingsFiles(cwd, env)) Object.assign(merged, readNamespace(file));

  const num = (value: unknown): number | undefined => {
    if (value === undefined || value === "" || value === null) return undefined;
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  };
  const agentNames = env.BRAIN_AGENT_NAMES
    ? env.BRAIN_AGENT_NAMES.split(",").map((s) => s.trim()).filter(Boolean)
    : ((merged.agentNames as string[] | undefined) ?? []);

  const cfg: BrainConfig = {
    dsn: (env.BRAIN_DSN ?? merged.dsn) as string,
    endpoint: (env.BRAIN_ENDPOINT ?? merged.endpoint) as string,
    llmModel: (env.BRAIN_LLM_MODEL ?? merged.llmModel) as string,
    embeddingModel: (env.BRAIN_EMBEDDING_MODEL ?? merged.embeddingModel) as string,
    embeddingDim: num(env.BRAIN_EMBEDDING_DIM ?? merged.embeddingDim) as number,
    self: (env.BRAIN_SELF ?? merged.self) as string,
    agentNames,
  };

  const missing = REQUIRED.filter((key) => {
    const value = cfg[key];
    return value === undefined || value === null || value === "";
  });
  if (missing.length > 0) {
    throw new Error(
      `pi-company-brain config missing: ${missing.join(", ")}. ` +
        `Set them under "${CONFIG_KEY}" in ~/.pi/agent/settings.json or via BRAIN_* env vars.`,
    );
  }
  // pgvector's HNSW index caps `vector` columns at 2000 dimensions.
  if (!Number.isInteger(cfg.embeddingDim) || cfg.embeddingDim < 1 || cfg.embeddingDim > 2000) {
    throw new Error("pi-company-brain config: embeddingDim must be an integer between 1 and 2000");
  }
  return cfg;
}
```

- [ ] **Step 5: Run tests and typecheck**

Run: `npx vitest run tests/config.test.ts && npx tsc --noEmit`
Expected: 5 tests PASS, typecheck clean.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts src/types.ts src/config.ts tests/config.test.ts
git commit -m "feat: package scaffold and config loader"
```

---

## Task 2: Database provisioning, schema, and migration

**Files:**
- Create: `src/schema.sql`
- Create: `src/migrate.ts`
- Create: `scripts/migrate.ts`
- Test: `tests/migrate.test.ts`

- [ ] **Step 1: Provision the database on devserver**

devserver already has the `pgvector/pgvector:0.8.7-pg18-trixie` image pulled. Run on devserver:

```bash
ssh zosma@<devserver-tailnet-ip> 'docker run -d --name company-brain-db \
  -e POSTGRES_PASSWORD=<password> -e POSTGRES_USER=brain -e POSTGRES_DB=brain \
  -p <devserver-tailnet-ip>:5435:5432 pgvector/pgvector:0.8.7-pg18-trixie'
```

The port is bound to devserver's Tailscale address only, so every Tailscale machine can reach it and nothing else can.

Expected: prints a container id. Verify:

```bash
ssh zosma@<devserver-tailnet-ip> 'docker exec company-brain-db psql -U brain -d brain -c "CREATE EXTENSION IF NOT EXISTS vector; SELECT extversion FROM pg_extension WHERE extname = '\''vector'\'';"'
```

Expected: succeeds and prints `0.8.7`. DSN for every machine, over Tailscale:
`postgres://brain:<password>@<devserver-tailnet-ip>:5435/brain`

- [ ] **Step 1b: Read the real embedding dimension**

The schema bakes the dimension into the `vector(N)` column, and re-running the migration does not change an existing column. Read it from the live model before migrating:

```bash
curl -s http://<cachyos-tailnet-ip>:8001/v1/embeddings -H 'Content-Type: application/json' \
  -d '{"model":"embeddinggemma-2","input":"dimension probe"}' | jq '.data[0].embedding | length'
```

Expected: `768` (today's `embeddinggemma-2`). Use this number as `BRAIN_EMBEDDING_DIM` / `embeddingDim` in every later step. If it prints something else, use that number everywhere instead of 768. If the model id is gone, list ids with `curl -s http://<cachyos-tailnet-ip>:8001/v1/models` and pick the embedding model.

- [ ] **Step 2: Write the failing test**

`tests/migrate.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { schemaSql } from "../src/migrate.js";

describe("schemaSql", () => {
  it("substitutes the embedding dimension", () => {
    const sql = schemaSql(1024);
    expect(sql).toContain("vector(1024)");
    expect(sql).not.toContain("__DIM__");
  });

  it("declares both memory tables and all three indexes", () => {
    const sql = schemaSql(768);
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS entities");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS memories");
    expect(sql).toContain("memories_hnsw");
    expect(sql).toContain("memories_fts");
    expect(sql).toContain("memories_scope");
    expect(sql).toContain("hnsw.iterative_scan = relaxed_order");
  });

  it("rejects a dimension outside 1..2000", () => {
    expect(() => schemaSql(0)).toThrow(/dimension/);
    expect(() => schemaSql(2001)).toThrow(/dimension/);
    expect(() => schemaSql(3.5)).toThrow(/dimension/);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/migrate.test.ts`
Expected: FAIL — `Failed to resolve import "../src/migrate.js"`.

- [ ] **Step 4: Write the schema and migration**

`src/schema.sql`:

```sql
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS entities (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text NOT NULL CHECK (kind IN ('human', 'agent')),
  name       text NOT NULL UNIQUE,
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

-- Filtered HNSW search (active-only, per entity) keeps scanning until it has k rows.
-- Applies to new connections; the brain user is the database owner and superuser.
DO $$ BEGIN
  EXECUTE format('ALTER DATABASE %I SET hnsw.iterative_scan = relaxed_order', current_database());
END $$;
```

`src/migrate.ts`:

```ts
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "./db.js";

const SCHEMA_PATH = join(dirname(fileURLToPath(import.meta.url)), "schema.sql");

export function schemaSql(dim: number): string {
  if (!Number.isInteger(dim) || dim < 1 || dim > 2000) {
    throw new Error(`invalid embedding dimension: ${dim} (expected an integer 1..2000)`);
  }
  return readFileSync(SCHEMA_PATH, "utf8").replaceAll("__DIM__", String(dim));
}

export async function applySchema(db: Db, dim: number): Promise<void> {
  await db.query(schemaSql(dim));
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/migrate.test.ts`
Expected: 3 tests PASS.

- [ ] **Step 6: Add the migration CLI**

`scripts/migrate.ts`:

```ts
import { loadConfig } from "../src/config.js";
import { createDb } from "../src/db.js";
import { applySchema } from "../src/migrate.js";

const cfg = loadConfig(process.cwd());
const db = createDb(cfg.dsn);
try {
  await applySchema(db, cfg.embeddingDim);
  console.log(`schema applied (vector(${cfg.embeddingDim}))`);
} finally {
  await db.close();
}
```

- [ ] **Step 7: Verify the migration against the real database**

Run: `BRAIN_DSN='postgres://brain:<password>@<devserver-tailnet-ip>:5435/brain' BRAIN_ENDPOINT=http://x BRAIN_LLM_MODEL=x BRAIN_EMBEDDING_MODEL=x BRAIN_EMBEDDING_DIM=768 BRAIN_SELF=arjun npx tsx scripts/migrate.ts`
(768 is the number from Step 1b.)
Expected: prints `schema applied (vector(768))`.

Run: `psql 'postgres://brain:<password>@<devserver-tailnet-ip>:5435/brain' -c '\d memories' -c 'SHOW hnsw.iterative_scan'`
Expected: shows `embedding vector(768)`, the three indexes, and `relaxed_order`. (If Tailscale is not up on this box, run `ssh zosma@<devserver-tailnet-ip> "docker exec company-brain-db psql -U brain -d brain -c '\d memories' -c 'SHOW hnsw.iterative_scan'"`.)

- [ ] **Step 8: Commit**

```bash
git add src/schema.sql src/migrate.ts scripts/migrate.ts tests/migrate.test.ts
git commit -m "feat: pgvector schema and migration"
```

---

## Task 3: Database interface

**Files:**
- Create: `src/db.ts`
- Create: `tests/fakes.ts`
- Test: `tests/db.test.ts`

- [ ] **Step 1: Write the failing test**

`tests/db.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { vectorLiteral } from "../src/db.js";

describe("vectorLiteral", () => {
  it("renders a pgvector literal", () => {
    expect(vectorLiteral([0.1, -2, 3.5])).toBe("[0.1,-2,3.5]");
  });

  it("rejects non-finite values", () => {
    expect(() => vectorLiteral([1, Number.NaN])).toThrow(/non-finite/);
    expect(() => vectorLiteral([1, Number.POSITIVE_INFINITY])).toThrow(/non-finite/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/db.test.ts`
Expected: FAIL — `Failed to resolve import "../src/db.js"`.

- [ ] **Step 3: Write the implementation**

`src/db.ts`:

```ts
import pg from "pg";

/** Minimal database surface so units can be tested with a fake. */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** pgvector accepts the text form `[1,2,3]`, cast with `::vector`. */
export function vectorLiteral(vector: number[]): string {
  if (vector.some((n) => !Number.isFinite(n))) {
    throw new Error("embedding contains a non-finite value");
  }
  return `[${vector.join(",")}]`;
}

export function createDb(dsn: string): Db {
  const pool = new pg.Pool({ connectionString: dsn, max: 4 });

  const wrap = (
    run: (sql: string, params?: unknown[]) => Promise<pg.QueryResult>,
    close: () => Promise<void>,
  ): Db => ({
    async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
      const result = await run(sql, params);
      return result.rows as T[];
    },
    async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const tx = wrap((sql, params) => client.query(sql, params), async () => {});
        const out = await fn(tx);
        await client.query("COMMIT");
        return out;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    close,
  });

  return wrap((sql, params) => pool.query(sql, params), () => pool.end());
}
```

`tests/fakes.ts`:

```ts
import type { Db } from "../src/db.js";

/**
 * Records every query and answers from `handler`.
 * `handler` receives the SQL and params and returns the rows for that query.
 */
export class FakeDb implements Db {
  readonly calls: { sql: string; params?: unknown[] }[] = [];
  constructor(
    private handler: (sql: string, params?: unknown[]) => unknown[] = () => [],
  ) {}

  async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
    this.calls.push({ sql, params });
    return (await this.handler(sql, params)) as T[];
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return fn(this);
  }

  async close(): Promise<void> {}
}

/** A fetch stub returning a JSON body, recording each request. */
export function fakeFetch(body: unknown, status = 200) {
  const requests: { url: string; body: unknown }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({
      url: String(url),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { impl, requests };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/db.test.ts && npx tsc --noEmit`
Expected: 2 tests PASS, typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add src/db.ts tests/fakes.ts tests/db.test.ts
git commit -m "feat: database interface and test fakes"
```

---

## Task 4: Entity resolution

**Files:**
- Create: `src/entities.ts`
- Test: `tests/entities.test.ts`

- [ ] **Step 1: Write the failing test**

`tests/entities.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { normalizeName, resolveEntity } from "../src/entities.js";
import { FakeDb } from "./fakes.js";

describe("normalizeName", () => {
  it("trims, lowercases and collapses whitespace", () => {
    expect(normalizeName("  Arjun   Kumar ")).toBe("arjun kumar");
  });
});

describe("resolveEntity", () => {
  it("upserts and returns the entity id, defaulting to human", async () => {
    const db = new FakeDb(() => [{ id: "e1" }]);
    const id = await resolveEntity(db, "  Arjun ", ["pm-agent"]);
    expect(id).toBe("e1");
    expect(db.calls[0].sql).toContain("ON CONFLICT (name)");
    expect(db.calls[0].params).toEqual(["human", "arjun"]);
  });

  it("marks configured agent names as agents", async () => {
    const db = new FakeDb(() => [{ id: "e2" }]);
    await resolveEntity(db, "PM-Agent", ["pm-agent"]);
    expect(db.calls[0].params).toEqual(["agent", "pm-agent"]);
  });

  it("honours an explicit kind override", async () => {
    const db = new FakeDb(() => [{ id: "e3" }]);
    await resolveEntity(db, "pm-agent", ["pm-agent"], "human");
    expect(db.calls[0].params).toEqual(["human", "pm-agent"]);
  });

  it("rejects an empty name", async () => {
    const db = new FakeDb();
    await expect(resolveEntity(db, "   ", [])).rejects.toThrow(/empty/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/entities.test.ts`
Expected: FAIL — `Failed to resolve import "../src/entities.js"`.

- [ ] **Step 3: Write the implementation**

`src/entities.ts`:

```ts
import type { Db } from "./db.js";

export type EntityKind = "human" | "agent";

export function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Property: one entity per normalized name, created on first use.
 * `ON CONFLICT DO UPDATE` (not `DO NOTHING`) so RETURNING always yields a row.
 */
export async function resolveEntity(
  db: Db,
  name: string,
  agentNames: string[],
  kindOverride?: EntityKind,
): Promise<string> {
  const normalized = normalizeName(name);
  if (!normalized) throw new Error("entity name is empty");

  const knownAgents = agentNames.map(normalizeName);
  const kind: EntityKind = kindOverride ?? (knownAgents.includes(normalized) ? "agent" : "human");

  const rows = await db.query<{ id: string }>(
    `INSERT INTO entities (kind, name) VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [kind, normalized],
  );
  return rows[0].id;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/entities.test.ts`
Expected: 5 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/entities.ts tests/entities.test.ts
git commit -m "feat: entity normalization and resolution"
```

---

## Task 5: Reciprocal rank fusion

**Files:**
- Create: `src/rrf.ts`
- Test: `tests/rrf.test.ts`

- [ ] **Step 1: Write the failing test**

`tests/rrf.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { reciprocalRankFusion } from "../src/rrf.js";

describe("reciprocalRankFusion", () => {
  it("ranks an item found by both searches above one found by only one", () => {
    const fused = reciprocalRankFusion([[{ id: "a" }, { id: "b" }], [{ id: "b" }]], 60);
    expect(fused.map((r) => r.id)).toEqual(["b", "a"]);
  });

  it("scores with 1/(k + rank), rank starting at 1", () => {
    const fused = reciprocalRankFusion([[{ id: "a" }]], 60);
    expect(fused[0].score).toBeCloseTo(1 / 61, 10);
  });

  it("is stable for ties by id", () => {
    const fused = reciprocalRankFusion([[{ id: "b" }], [{ id: "a" }]], 60);
    expect(fused.map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("handles one empty list", () => {
    const fused = reciprocalRankFusion([[], [{ id: "a" }, { id: "z" }]], 60);
    expect(fused.map((r) => r.id)).toEqual(["a", "z"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/rrf.test.ts`
Expected: FAIL — `Failed to resolve import "../src/rrf.js"`.

- [ ] **Step 3: Write the implementation**

`src/rrf.ts`:

```ts
export interface Ranked {
  id: string;
}

/**
 * Reciprocal rank fusion (Cormack et al.). k=60 is the customary constant.
 * Ties break by id so results are deterministic.
 */
export function reciprocalRankFusion(
  lists: Ranked[][],
  k = 60,
): { id: string; score: number }[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((item, index) => {
      scores.set(item.id, (scores.get(item.id) ?? 0) + 1 / (k + index + 1));
    });
  }
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/rrf.test.ts`
Expected: 4 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/rrf.ts tests/rrf.test.ts
git commit -m "feat: reciprocal rank fusion"
```

---

## Task 6: Embedding client

**Files:**
- Create: `src/embed.ts`
- Test: `tests/embed.test.ts`

- [ ] **Step 1: Write the failing test**

`tests/embed.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { createEmbedder } from "../src/embed.js";
import { fakeFetch } from "./fakes.js";

const cfg = {
  endpoint: "http://llm:8001/v1",
  embeddingModel: "bge-m3",
  embeddingDim: 3,
};

describe("createEmbedder", () => {
  it("posts to /embeddings and returns the vector", async () => {
    const { impl, requests } = fakeFetch({ data: [{ embedding: [0.1, 0.2, 0.3] }] });
    const embed = createEmbedder(cfg, impl);
    expect(await embed("hello")).toEqual([0.1, 0.2, 0.3]);
    expect(requests[0].url).toBe("http://llm:8001/v1/embeddings");
    expect(requests[0].body).toEqual({ model: "bge-m3", input: "hello" });
  });

  it("throws on a non-2xx response", async () => {
    const { impl } = fakeFetch({ error: "boom" }, 500);
    const embed = createEmbedder(cfg, impl);
    await expect(embed("hello")).rejects.toThrow(/500/);
  });

  it("throws when the vector length disagrees with embeddingDim", async () => {
    const { impl } = fakeFetch({ data: [{ embedding: [0.1, 0.2] }] });
    const embed = createEmbedder(cfg, impl);
    await expect(embed("hello")).rejects.toThrow(/dim/);
  });

  it("throws when the response carries no vector", async () => {
    const { impl } = fakeFetch({ data: [] });
    const embed = createEmbedder(cfg, impl);
    await expect(embed("hello")).rejects.toThrow(/no vector/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/embed.test.ts`
Expected: FAIL — `Failed to resolve import "../src/embed.js"`.

- [ ] **Step 3: Write the implementation**

`src/embed.ts`:

```ts
export type Embedder = (text: string) => Promise<number[]>;

export interface EmbedConfig {
  endpoint: string;
  embeddingModel: string;
  embeddingDim: number;
}

export function createEmbedder(cfg: EmbedConfig, fetchImpl: typeof fetch = fetch): Embedder {
  const url = `${cfg.endpoint.replace(/\/+$/, "")}/embeddings`;
  return async (text) => {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: cfg.embeddingModel, input: text }),
    });
    if (!response.ok) {
      throw new Error(`embedding request failed: ${response.status}`);
    }
    const body = (await response.json()) as { data?: { embedding?: number[] }[] };
    const vector = body.data?.[0]?.embedding;
    if (!vector || vector.length === 0) {
      throw new Error("embedding response contained no vector");
    }
    if (vector.length !== cfg.embeddingDim) {
      throw new Error(
        `embedding dim ${vector.length} does not match configured embeddingDim ${cfg.embeddingDim}`,
      );
    }
    return vector;
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/embed.test.ts`
Expected: 4 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/embed.ts tests/embed.test.ts
git commit -m "feat: embedding client"
```

---

## Task 7: Judgement and distillation clients

The LLM decides whether a new memory duplicates, supersedes, or is new. Its answer is untrusted: ids it invents must never retire a memory.

**Files:**
- Create: `src/llm.ts`
- Test: `tests/llm.test.ts`

- [ ] **Step 1: Write the failing test**

`tests/llm.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { createDistiller, createJudge, parseCandidates, parseVerdict } from "../src/llm.js";
import { fakeFetch } from "./fakes.js";

const ids = ["m1", "m2"];

describe("parseVerdict", () => {
  it("returns insert when there is nothing to compare against", () => {
    expect(parseVerdict({ action: "duplicate", id: "m1" }, [])).toEqual({ action: "insert" });
  });

  it("accepts a duplicate verdict naming a candidate", () => {
    expect(parseVerdict({ action: "duplicate", id: "m2" }, ids)).toEqual({
      action: "duplicate",
      id: "m2",
    });
  });

  it("drops a duplicate id that is not a candidate", () => {
    expect(parseVerdict({ action: "duplicate", id: "ghost" }, ids)).toEqual({ action: "insert" });
  });

  it("defaults a duplicate verdict without an id to the most similar candidate", () => {
    expect(parseVerdict({ action: "duplicate" }, ids)).toEqual({ action: "duplicate", id: "m1" });
  });

  it("keeps only candidate ids in a supersede verdict", () => {
    expect(parseVerdict({ action: "supersede", ids: ["m1", "ghost"] }, ids)).toEqual({
      action: "supersede",
      ids: ["m1"],
    });
  });

  it("falls back to insert when every supersede id is invented", () => {
    expect(parseVerdict({ action: "supersede", ids: ["ghost"] }, ids)).toEqual({ action: "insert" });
  });

  it("falls back to insert for garbage", () => {
    expect(parseVerdict(null, ids)).toEqual({ action: "insert" });
    expect(parseVerdict({ action: "nonsense" }, ids)).toEqual({ action: "insert" });
  });
});

describe("createJudge", () => {
  const cfg = { endpoint: "http://llm:8001/v1", llmModel: "judge" };

  it("sends the candidates and parses the reply", async () => {
    const { impl, requests } = fakeFetch({
      choices: [{ message: { content: '{"action":"supersede","ids":["m1"]}' } }],
    });
    const judge = createJudge(cfg, impl);
    const verdict = await judge({
      content: "Correction",
      category: "howto",
      candidates: [{ id: "m1", content: "Old way", category: "howto" }],
    });
    expect(verdict).toEqual({ action: "supersede", ids: ["m1"] });
    const body = requests[0].body as { messages: { content: string }[] };
    expect(body.messages[1].content).toContain("Old way");
    expect(body.messages[1].content).toContain("Correction");
  });

  it("tolerates a fenced json reply", async () => {
    const { impl } = fakeFetch({
      choices: [{ message: { content: '```json\n{"action":"duplicate","id":"m1"}\n```' } }],
    });
    const judge = createJudge(cfg, impl);
    expect(
      await judge({
        content: "x",
        category: "fact",
        candidates: [{ id: "m1", content: "y", category: "fact" }],
      }),
    ).toEqual({ action: "duplicate", id: "m1" });
  });

  it("throws so the caller can fail open", async () => {
    const { impl } = fakeFetch({ error: "boom" }, 500);
    const judge = createJudge(cfg, impl);
    await expect(
      judge({ content: "x", category: "fact", candidates: [{ id: "m1", content: "y", category: "fact" }] }),
    ).rejects.toThrow(/500/);
  });
});

describe("parseCandidates", () => {
  it("keeps valid categories and drops the rest", () => {
    expect(
      parseCandidates({
        memories: [
          { category: "fact", content: " Accounting closes books on the 5th. " },
          { category: "history", content: "nope" },
          { category: "lesson", content: "" },
        ],
      }),
    ).toEqual([{ category: "fact", content: "Accounting closes books on the 5th." }]);
  });

  it("returns an empty list for garbage", () => {
    expect(parseCandidates(null)).toEqual([]);
    expect(parseCandidates({ memories: "no" })).toEqual([]);
  });
});

describe("createDistiller", () => {
  it("returns parsed candidates from a session chunk", async () => {
    const { impl } = fakeFetch({
      choices: [{ message: { content: '{"memories":[{"category":"howto","content":"Run hk.pkl check before pushing."}]}' } }],
    });
    const distill = createDistiller({ endpoint: "http://llm:8001/v1", llmModel: "distill" }, impl);
    expect(await distill("user: how do we push?")).toEqual([
      { category: "howto", content: "Run hk.pkl check before pushing." },
    ]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/llm.test.ts`
Expected: FAIL — `Failed to resolve import "../src/llm.js"`.

- [ ] **Step 3: Write the implementation**

`src/llm.ts`:

```ts
import { CATEGORIES, type Category } from "./types.js";

export type Verdict =
  | { action: "insert" }
  | { action: "duplicate"; id: string }
  | { action: "supersede"; ids: string[] };

export interface JudgeInput {
  content: string;
  category: Category;
  candidates: { id: string; content: string; category: string }[];
}

export type Judge = (input: JudgeInput) => Promise<Verdict>;
export type Distiller = (text: string) => Promise<{ category: Category; content: string }[]>;

export interface LlmConfig {
  endpoint: string;
  llmModel: string;
}

/**
 * Untrusted model reply → verdict. Ids that are not among the prefetched
 * candidates are discarded, so an invented id can never retire a memory.
 * When a duplicate verdict carries no id, the most similar candidate wins
 * (candidates arrive ordered by cosine similarity).
 */
export function parseVerdict(raw: unknown, candidateIds: string[]): Verdict {
  if (candidateIds.length === 0) return { action: "insert" };
  if (!raw || typeof raw !== "object") return { action: "insert" };
  const obj = raw as Record<string, unknown>;
  const action = typeof obj.action === "string" ? obj.action.trim().toLowerCase() : "";

  if (action === "duplicate") {
    const id = typeof obj.id === "string" ? obj.id : candidateIds[0];
    return candidateIds.includes(id) ? { action: "duplicate", id } : { action: "insert" };
  }
  if (action === "supersede") {
    const raw = Array.isArray(obj.ids) ? obj.ids : [];
    const ids = raw.filter((value): value is string => typeof value === "string" && candidateIds.includes(value));
    return ids.length > 0 ? { action: "supersede", ids: [...new Set(ids)] } : { action: "insert" };
  }
  return { action: "insert" };
}

export function parseCandidates(raw: unknown): { category: Category; content: string }[] {
  if (!raw || typeof raw !== "object") return [];
  const list = (raw as Record<string, unknown>).memories;
  if (!Array.isArray(list)) return [];
  const out: { category: Category; content: string }[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const { category, content } = item as Record<string, unknown>;
    if (typeof content !== "string" || typeof category !== "string") continue;
    const text = content.trim();
    if (!text) continue;
    if (!CATEGORIES.includes(category as Category)) continue;
    out.push({ category: category as Category, content: text });
  }
  return out;
}

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function chatJson(cfg: LlmConfig, system: string, user: string, fetchImpl: typeof fetch): Promise<unknown> {
  const url = `${cfg.endpoint.replace(/\/+$/, "")}/chat/completions`;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: cfg.llmModel,
      temperature: 0,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!response.ok) throw new Error(`llm request failed: ${response.status}`);
  const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  const content = body.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("llm response contained no message content");
  return extractJson(content);
}

const JUDGE_SYSTEM = `You maintain a curated company memory. Decide how a new memory relates to existing ones.
Reply with JSON only: {"action":"insert"} | {"action":"duplicate","id":"<id>"} | {"action":"supersede","ids":["<id>",...]}
- duplicate: the new memory says the same thing as an existing one. Pick the closest.
- supersede: the new memory corrects, replaces or makes an existing one obsolete. List every such id.
- insert: the new memory is different knowledge.
Use only ids from the candidates. Never invent an id.`;

export function createJudge(cfg: LlmConfig, fetchImpl: typeof fetch = fetch): Judge {
  return async (input) => {
    const candidateIds = input.candidates.map((c) => c.id);
    const user = [
      `New memory [${input.category}]: ${input.content}`,
      "",
      "Existing memories:",
      ...input.candidates.map((c) => `- id=${c.id} [${c.category}] ${c.content}`),
    ].join("\n");
    return parseVerdict(await chatJson(cfg, JUDGE_SYSTEM, user, fetchImpl), candidateIds);
  };
}

const DISTILL_SYSTEM = `You distil work sessions into durable company memory.
Save only knowledge a future colleague or agent would need: durable facts, settled decisions, corrections ("we used to do X, now Y"), mistakes not to repeat, and procedures that were done and corrected.
Do NOT save routine progress, greetings, transient debugging, or anything only meaningful inside one conversation.
Each memory is one self-contained sentence, understandable without the session.
Reply with JSON only: {"memories":[{"category":"fact","content":"..."}]}
category is one of: fact (durable fact or preference), lesson (a mistake and what not to do), howto (a procedure that works). Return {"memories":[]} when the session holds nothing durable.`;

export function createDistiller(cfg: LlmConfig, fetchImpl: typeof fetch = fetch): Distiller {
  return async (text) => parseCandidates(await chatJson(cfg, DISTILL_SYSTEM, text, fetchImpl));
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/llm.test.ts`
Expected: 12 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/llm.ts tests/llm.test.ts
git commit -m "feat: verdict and distillation clients"
```

---

## Task 8: Remember (gated write path)

**Files:**
- Create: `src/remember.ts`
- Test: `tests/remember.test.ts`

- [ ] **Step 1: Write the failing test**

`tests/remember.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import type { BrainConfig } from "../src/config.js";
import type { Verdict } from "../src/llm.js";
import { remember } from "../src/remember.js";
import { FakeDb } from "./fakes.js";

const cfg: BrainConfig = {
  dsn: "postgres://unused",
  endpoint: "http://llm/v1",
  llmModel: "judge",
  embeddingModel: "embed",
  embeddingDim: 3,
  self: "arjun",
  agentNames: ["pm-agent"],
};

const provenance = { session_id: "s1", machine: "omarchy", cwd: "/tmp", model: "claude" };
const embed = async () => [0.1, 0.2, 0.3];

/** Routes queries by SQL shape: entity upsert, candidate select, insert, update. */
function dbWith(rows: {
  entity?: string;
  candidates?: { id: string; content: string; category: string }[];
  inserted?: string;
}) {
  return new FakeDb((sql) => {
    if (sql.includes("INSERT INTO entities")) return [{ id: rows.entity ?? "e1" }];
    if (sql.includes("ORDER BY embedding")) return rows.candidates ?? [];
    if (sql.includes("INSERT INTO memories")) return [{ id: rows.inserted ?? "new" }];
    return [];
  });
}

describe("remember", () => {
  it("inserts when the judge says insert", async () => {
    const db = dbWith({ candidates: [{ id: "m1", content: "old", category: "fact" }] });
    const judge = async (): Promise<Verdict> => ({ action: "insert" });
    const result = await remember({ db, cfg, embed, judge, provenance }, { category: "fact", content: "new fact" });
    expect(result).toEqual({ action: "inserted", id: "new" });
    const insert = db.calls.find((c) => c.sql.includes("INSERT INTO memories"));
    expect(insert?.params?.[0]).toBe("e1");
    expect(insert?.params?.[3]).toBe("[0.1,0.2,0.3]");
    expect(JSON.parse(String(insert?.params?.[4])).dedup).toBe("run");
  });

  it("only prefetches active memories of the same entity", async () => {
    const db = dbWith({});
    await remember({ db, cfg, embed, judge: async () => ({ action: "insert" }), provenance }, {
      category: "fact",
      content: "x",
    });
    const select = db.calls.find((c) => c.sql.includes("ORDER BY embedding"));
    expect(select?.sql).toContain("entity_id = $1");
    expect(select?.sql).toContain("status = 'active'");
    expect(select?.sql).toContain("LIMIT 8");
  });

  it("returns duplicate without writing", async () => {
    const db = dbWith({ candidates: [{ id: "m1", content: "old", category: "fact" }] });
    const result = await remember(
      { db, cfg, embed, judge: async (): Promise<Verdict> => ({ action: "duplicate", id: "m1" }), provenance },
      { category: "fact", content: "same" },
    );
    expect(result).toEqual({ action: "duplicate", id: "m1" });
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
  });

  it("supersedes the listed candidates in one transaction", async () => {
    const db = dbWith({
      candidates: [
        { id: "m1", content: "old", category: "howto" },
        { id: "m2", content: "older", category: "howto" },
      ],
      inserted: "new",
    });
    const result = await remember(
      { db, cfg, embed, judge: async (): Promise<Verdict> => ({ action: "supersede", ids: ["m1"] }), provenance },
      { category: "howto", content: "corrected" },
    );
    expect(result).toEqual({ action: "superseded", id: "new", superseded_ids: ["m1"] });
    const update = db.calls.find((c) => c.sql.includes("UPDATE memories"));
    expect(update?.params).toEqual(["new", ["m1"]]);
    expect(update?.sql).toContain("status = 'active'");
  });

  it("fails open when the judge throws: inserts with dedup skipped", async () => {
    const db = dbWith({ candidates: [{ id: "m1", content: "old", category: "fact" }] });
    const result = await remember(
      { db, cfg, embed, judge: async () => Promise.reject(new Error("boom")), provenance },
      { category: "fact", content: "x" },
    );
    expect(result.action).toBe("inserted");
    const insert = db.calls.find((c) => c.sql.includes("INSERT INTO memories"));
    expect(JSON.parse(String(insert?.params?.[4])).dedup).toBe("skipped");
  });

  it("propagates embedding failures instead of writing", async () => {
    const db = dbWith({});
    await expect(
      remember(
        {
          db,
          cfg,
          embed: async () => Promise.reject(new Error("no endpoint")),
          judge: async () => ({ action: "insert" }),
          provenance,
        },
        { category: "fact", content: "x" },
      ),
    ).rejects.toThrow(/no endpoint/);
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
  });

  it("defaults the entity to config self and infers agent kind", async () => {
    const db = dbWith({});
    await remember(
      { db, cfg, embed, judge: async () => ({ action: "insert" }), provenance },
      { category: "fact", content: "x", entity: "PM-Agent" },
    );
    const upsert = db.calls.find((c) => c.sql.includes("INSERT INTO entities"));
    expect(upsert?.params).toEqual(["agent", "pm-agent"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/remember.test.ts`
Expected: FAIL — `Failed to resolve import "../src/remember.js"`.

- [ ] **Step 3: Write the implementation**

`src/remember.ts`:

```ts
import type { BrainConfig } from "./config.js";
import { vectorLiteral, type Db } from "./db.js";
import type { Embedder } from "./embed.js";
import { resolveEntity, type EntityKind } from "./entities.js";
import type { Judge, Verdict } from "./llm.js";
import type { Category } from "./types.js";

export interface Provenance {
  session_id: string | null;
  machine: string;
  cwd: string;
  model: string | null;
  dedup: "run" | "skipped";
}

export interface RememberInput {
  category: Category;
  content: string;
  entity?: string;
  kind?: EntityKind;
}

export type RememberResult =
  | { action: "inserted"; id: string }
  | { action: "superseded"; id: string; superseded_ids: string[] }
  | { action: "duplicate"; id: string };

export interface RememberDeps {
  db: Db;
  cfg: BrainConfig;
  embed: Embedder;
  judge: Judge;
  provenance: Omit<Provenance, "dedup">;
}

/**
 * The gated write path. Embedding failures are fatal (the column is NOT NULL);
 * a failed judge fails open — a possible duplicate beats a lost memory.
 */
export async function remember(deps: RememberDeps, input: RememberInput): Promise<RememberResult> {
  const { db, cfg } = deps;
  const content = input.content.trim();
  if (!content) throw new Error("memory content is empty");

  const entityId = await resolveEntity(db, input.entity ?? cfg.self, cfg.agentNames, input.kind);
  const vector = await deps.embed(content);

  const candidates = await db.query<{ id: string; content: string; category: string }>(
    `SELECT id, content, category FROM memories
     WHERE entity_id = $1 AND status = 'active'
     ORDER BY embedding <=> $2::vector
     LIMIT 8`,
    [entityId, vectorLiteral(vector)],
  );

  let verdict: Verdict = { action: "insert" };
  let dedup: Provenance["dedup"] = "run";
  if (candidates.length > 0) {
    try {
      verdict = await deps.judge({ content, category: input.category, candidates });
    } catch {
      dedup = "skipped";
    }
  }
  const provenance: Provenance = { ...deps.provenance, dedup };

  if (verdict.action === "duplicate") {
    return { action: "duplicate", id: verdict.id };
  }
  const supersedeIds = verdict.action === "supersede" ? verdict.ids : [];

  return db.transaction(async (tx) => {
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO memories (entity_id, category, content, embedding, provenance)
       VALUES ($1, $2, $3, $4::vector, $5::jsonb)
       RETURNING id`,
      [entityId, input.category, content, vectorLiteral(vector), JSON.stringify(provenance)],
    );
    const id = inserted[0].id;
    if (supersedeIds.length === 0) return { action: "inserted" as const, id };

    await tx.query(
      `UPDATE memories SET status = 'superseded', superseded_by = $1, updated_at = now()
       WHERE id = ANY($2::uuid[]) AND status = 'active'`,
      [id, supersedeIds],
    );
    return { action: "superseded" as const, id, superseded_ids: supersedeIds };
  });
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/remember.test.ts`
Expected: 7 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/remember.ts tests/remember.test.ts
git commit -m "feat: gated remember write path"
```

---

## Task 9: Recall

**Files:**
- Create: `src/recall.ts`
- Test: `tests/recall.test.ts`

- [ ] **Step 1: Write the failing test**

`tests/recall.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { recall } from "../src/recall.js";
import { FakeDb } from "./fakes.js";

const embed = async () => [0.1, 0.2, 0.3];

function hit(id: string, content: string, category = "fact") {
  return {
    id,
    content,
    category,
    entity: "arjun",
    created_at: "2026-12-12T00:00:00Z",
    provenance: { session_id: "s1" },
  };
}

function dbWith(vectorRows: unknown[], ftsRows: unknown[]) {
  return new FakeDb((sql) => (sql.includes("<=>") ? vectorRows : ftsRows));
}

describe("recall", () => {
  it("fuses vector and full-text results", async () => {
    const db = dbWith([hit("a", "alpha"), hit("b", "beta")], [hit("b", "beta"), hit("c", "gamma")]);
    const results = await recall({ db, embed }, { query: "beta" });
    expect(results[0].id).toBe("b");
    expect(results.map((r) => r.id).sort()).toEqual(["a", "b", "c"]);
  });

  it("trips the limit", async () => {
    const db = dbWith([hit("a", "x"), hit("b", "y")], [hit("c", "z")]);
    const results = await recall({ db, embed }, { query: "x", limit: 2 });
    expect(results).toHaveLength(2);
  });

  it("applies status and filters inside both searches", async () => {
    const db = dbWith([], []);
    await recall({ db, embed }, { query: "books", entity: " Arjun ", category: "howto" });
    const [vector, fts] = db.calls;
    for (const call of [vector, fts]) {
      expect(call.sql).toContain("m.status = 'active'");
      expect(call.sql).toContain("FROM entities WHERE name = $2");
      expect(call.sql).toContain("m.category = $3");
      expect(call.params?.[1]).toBe("arjun");
      expect(call.params?.[2]).toBe("howto");
    }
    expect(vector.sql).toContain("<=>");
    expect(fts.sql).toContain("websearch_to_tsquery('english', $1)");
  });

  it("falls back to full-text only when embedding fails", async () => {
    const db = dbWith([], [hit("c", "gamma")]);
    const results = await recall(
      { db, embed: async () => Promise.reject(new Error("down")) },
      { query: "gamma" },
    );
    expect(results.map((r) => r.id)).toEqual(["c"]);
    expect(db.calls.some((c) => c.sql.includes("<=>"))).toBe(false);
  });

  it("returns an empty list when nothing matches", async () => {
    const db = dbWith([], []);
    expect(await recall({ db, embed }, { query: "nothing" })).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/recall.test.ts`
Expected: FAIL — `Failed to resolve import "../src/recall.js"`.

- [ ] **Step 3: Write the implementation**

`src/recall.ts`:

```ts
import { vectorLiteral, type Db } from "./db.js";
import type { Embedder } from "./embed.js";
import { normalizeName } from "./entities.js";
import { reciprocalRankFusion } from "./rrf.js";
import type { Category, MemoryHit } from "./types.js";

// created_at::text: node-postgres returns timestamptz as Date; the tools slice it as a string.
const SELECT_COLUMNS = `m.id, m.content, m.category, e.name AS entity, m.created_at::text AS created_at, m.provenance`;

export interface RecallDeps {
  db: Db;
  embed: Embedder;
}

export interface RecallInput {
  query: string;
  entity?: string;
  category?: Category;
  limit?: number;
}

/** Filters shared by both searches. `startIndex` is the first free $n. */
function filterClause(startIndex: number, entity?: string, category?: Category) {
  const parts = ["m.status = 'active'"];
  const params: unknown[] = [];
  let index = startIndex;
  if (entity) {
    params.push(normalizeName(entity));
    parts.push(`m.entity_id = (SELECT id FROM entities WHERE name = $${index++})`);
  }
  if (category) {
    params.push(category);
    parts.push(`m.category = $${index++}`);
  }
  return { sql: parts.join(" AND "), params };
}

/**
 * Hybrid recall. Filters live inside both searches so a scoped query is not
 * starved by globally-ranked results. A failed embedding degrades to FTS.
 */
export async function recall(deps: RecallDeps, input: RecallInput): Promise<MemoryHit[]> {
  const limit = input.limit ?? 10;
  const filters = filterClause(2, input.entity, input.category);
  const lists: MemoryHit[][] = [];

  try {
    const vector = vectorLiteral(await deps.embed(input.query));
    lists.push(
      await deps.db.query<MemoryHit>(
        `SELECT ${SELECT_COLUMNS}
         FROM memories m JOIN entities e ON e.id = m.entity_id
         WHERE ${filters.sql}
         ORDER BY m.embedding <=> $1::vector
         LIMIT 50`,
        [vector, ...filters.params],
      ),
    );
  } catch {
    // FTS-only fallback: recall must still work without the embedding endpoint.
  }

  lists.push(
    await deps.db.query<MemoryHit>(
      `SELECT ${SELECT_COLUMNS}
       FROM memories m JOIN entities e ON e.id = m.entity_id
       WHERE ${filters.sql} AND m.tsv @@ websearch_to_tsquery('english', $1)
       ORDER BY ts_rank(m.tsv, websearch_to_tsquery('english', $1)) DESC
       LIMIT 50`,
      [input.query, ...filters.params],
    ),
  );

  const byId = new Map<string, MemoryHit>();
  for (const list of lists) for (const row of list) byId.set(row.id, row);

  return reciprocalRankFusion(lists)
    .slice(0, limit)
    .map((ranked) => byId.get(ranked.id))
    .filter((row): row is MemoryHit => row !== undefined);
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/recall.test.ts`
Expected: 5 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/recall.ts tests/recall.test.ts
git commit -m "feat: hybrid recall with in-search filters"
```

---

## Task 10: Profile

**Files:**
- Create: `src/profile.ts`
- Test: `tests/profile.test.ts`

- [ ] **Step 1: Write the failing test**

`tests/profile.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { profile } from "../src/profile.js";
import { FakeDb } from "./fakes.js";

function row(id: string, category: string) {
  return {
    id,
    category,
    content: `memory ${id}`,
    created_at: "2026-12-12T00:00:00Z",
    provenance: {},
  };
}

describe("profile", () => {
  it("groups entries by category, newest first as returned", async () => {
    const db = new FakeDb(() => [row("m1", "fact"), row("m2", "howto")]);
    const result = await profile({ db }, { entity: " Arjun " });
    expect(result.entries.map((e) => e.id)).toEqual(["m1", "m2"]);
    expect(result.truncated).toBe(false);
    expect(db.calls[0].params).toEqual(["arjun", 201]);
  });

  it("reports truncation when more than 200 active entries exist", async () => {
    const rows = Array.from({ length: 201 }, (_, i) => row(`m${i}`, "fact"));
    const db = new FakeDb(() => rows);
    const result = await profile({ db }, { entity: "arjun" });
    expect(result.entries).toHaveLength(200);
    expect(result.truncated).toBe(true);
  });

  it("only reads active entries and can filter by category", async () => {
    const db = new FakeDb(() => []);
    await profile({ db }, { entity: "arjun", category: "lesson" });
    const sql = db.calls[0].sql;
    expect(sql).toContain("m.status = 'active'");
    expect(sql).toContain("m.category = $3");
    expect(db.calls[0].params).toEqual(["arjun", 201, "lesson"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/profile.test.ts`
Expected: FAIL — `Failed to resolve import "../src/profile.js"`.

- [ ] **Step 3: Write the implementation**

`src/profile.ts`:

```ts
import type { Db } from "./db.js";
import { normalizeName } from "./entities.js";
import type { Category } from "./types.js";

const CAP = 200;

export interface ProfileEntry {
  id: string;
  category: Category;
  content: string;
  created_at: string;
  provenance: Record<string, unknown>;
}

export interface ProfileResult {
  entity: string;
  entries: ProfileEntry[];
  truncated: boolean;
}

export async function profile(
  deps: { db: Db },
  input: { entity: string; category?: Category },
): Promise<ProfileResult> {
  const entity = normalizeName(input.entity);
  const params: unknown[] = [entity, CAP + 1];
  let categoryFilter = "";
  if (input.category) {
    params.push(input.category);
    categoryFilter = ` AND m.category = $3`;
  }

  const rows = await deps.db.query<ProfileEntry>(
    `SELECT m.id, m.category, m.content, m.created_at::text AS created_at, m.provenance
     FROM memories m JOIN entities e ON e.id = m.entity_id
     WHERE e.name = $1 AND m.status = 'active'${categoryFilter}
     ORDER BY m.category, m.created_at DESC
     LIMIT $2`,
    params,
  );

  return { entity, entries: rows.slice(0, CAP), truncated: rows.length > CAP };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/profile.test.ts`
Expected: 3 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/profile.ts tests/profile.test.ts
git commit -m "feat: entity profile view"
```

---

## Task 11: pi extension wiring

**Files:**
- Create: `extensions/company-brain.ts`
- Test: `tests/extension.test.ts`

- [ ] **Step 1: Write the failing test**

`tests/extension.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { registerCompanyBrain, type BrainDeps } from "../extensions/company-brain.js";
import { FakeDb } from "./fakes.js";
import type { BrainConfig } from "../src/config.js";

const cfg: BrainConfig = {
  dsn: "postgres://unused",
  endpoint: "http://llm/v1",
  llmModel: "judge",
  embeddingModel: "embed",
  embeddingDim: 3,
  self: "arjun",
  agentNames: ["pm-agent"],
};

function fakePi() {
  const tools: { name: string; description: string; execute: (...args: unknown[]) => Promise<unknown> }[] = [];
  const pi = {
    registerTool: (tool: unknown) => tools.push(tool as never),
  } as never;
  return { pi, tools };
}

const ctx = {
  cwd: "/tmp/work",
  model: { id: "claude" },
  sessionManager: { getSessionId: () => "sess-1" },
};

describe("registerCompanyBrain", () => {
  it("registers the three tools", () => {
    const { pi, tools } = fakePi();
    const deps: BrainDeps = {
      db: new FakeDb(),
      cfg,
      embed: async () => [0.1, 0.2, 0.3],
      judge: async () => ({ action: "insert" }),
    };
    registerCompanyBrain(pi, () => deps);
    expect(tools.map((t) => t.name)).toEqual(["brain_remember", "brain_recall", "brain_profile"]);
  });

  it("brain_remember writes and reports the action", async () => {
    const { pi, tools } = fakePi();
    const db = new FakeDb((sql) => {
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO memories")) return [{ id: "m1" }];
      return [];
    });
    registerCompanyBrain(pi, () => ({
      db,
      cfg,
      embed: async () => [0.1, 0.2, 0.3],
      judge: async () => ({ action: "insert" }),
    }));
    const tool = tools.find((t) => t.name === "brain_remember")!;
    const result = (await tool.execute("call-1", { category: "fact", content: "  " }, undefined, undefined, ctx)) as {
      content: { text: string }[];
    };
    expect(result.content[0].text).toMatch(/empty/i);
  });

  it("brain_profile returns the profile text", async () => {
    const { pi, tools } = fakePi();
    const db = new FakeDb(() => [
      {
        id: "m1",
        category: "howto",
        content: "Run hk.pkl before pushing",
        created_at: "2026-12-12T00:00:00Z",
        provenance: { session_id: "s1" },
      },
    ]);
    registerCompanyBrain(pi, () => ({ db, cfg, embed: async () => [0, 0, 0], judge: async () => ({ action: "insert" }) }));
    const tool = tools.find((t) => t.name === "brain_profile")!;
    const result = (await tool.execute("call-2", { entity: "arjun" }, undefined, undefined, ctx)) as {
      content: { text: string }[];
    };
    expect(result.content[0].text).toContain("Run hk.pkl before pushing");
    expect(result.content[0].text).toContain("howto");
  });

  it("surfaces database errors as text instead of throwing", async () => {
    const { pi, tools } = fakePi();
    const db = new FakeDb(() => {
      throw new Error("connect ECONNREFUSED");
    });
    registerCompanyBrain(pi, () => ({ db, cfg, embed: async () => [0, 0, 0], judge: async () => ({ action: "insert" }) }));
    const tool = tools.find((t) => t.name === "brain_recall")!;
    const result = (await tool.execute("call-3", { query: "x" }, undefined, undefined, ctx)) as {
      content: { text: string }[];
    };
    expect(result.content[0].text).toMatch(/ECONNREFUSED/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/extension.test.ts`
Expected: FAIL — `Failed to resolve import "../extensions/company-brain.js"`.

- [ ] **Step 3: Write the implementation**

`extensions/company-brain.ts`:

```ts
import { hostname } from "node:os";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadConfig, type BrainConfig } from "../src/config.js";
import { createDb, type Db } from "../src/db.js";
import { createEmbedder, type Embedder } from "../src/embed.js";
import { createJudge, type Judge } from "../src/llm.js";
import { profile } from "../src/profile.js";
import { recall } from "../src/recall.js";
import { remember } from "../src/remember.js";
import { CATEGORIES, type Category } from "../src/types.js";

export interface BrainDeps {
  db: Db;
  cfg: BrainConfig;
  embed: Embedder;
  judge: Judge;
}

function text(body: string) {
  // AgentToolResult requires `details`; the MVP returns text only.
  return { content: [{ type: "text" as const, text: body }], details: undefined };
}

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return text(`Company brain error: ${message}`);
}

interface ToolContext {
  cwd?: string;
  model?: { id?: string };
  sessionManager?: { getSessionId?: () => string };
}

const CATEGORY_DESCRIPTION =
  "fact = durable fact, preference, or how things are done here; " +
  "lesson = a mistake made and what not to do; " +
  "howto = a procedure that was done and corrected, so the next agent does not redo the correction.";

export function registerCompanyBrain(
  pi: ExtensionAPI,
  makeDeps?: (cwd: string) => BrainDeps,
): void {
  let cached: { cwd: string; deps: BrainDeps } | undefined;

  const resolveDeps = (cwd: string): BrainDeps => {
    if (makeDeps) return makeDeps(cwd);
    if (cached?.cwd === cwd) return cached.deps;
    const cfg = loadConfig(cwd);
    const deps: BrainDeps = {
      db: createDb(cfg.dsn),
      cfg,
      embed: createEmbedder(cfg),
      judge: createJudge(cfg),
    };
    cached = { cwd, deps };
    return deps;
  };

  const provenanceFor = (ctx: ToolContext) => ({
    session_id: ctx.sessionManager?.getSessionId?.() ?? null,
    machine: hostname(),
    cwd: ctx.cwd ?? process.cwd(),
    model: ctx.model?.id ?? null,
  });

  pi.registerTool({
    name: "brain_remember",
    label: "Company Brain Remember",
    description:
      "Store one durable piece of knowledge in the company brain, visible to every agent and person. " +
      "Remember only what a colleague or future agent would need: durable facts, settled decisions, " +
      "corrections to how something is done, mistakes not to repeat, and procedures that were fixed. " +
      "Do NOT remember routine progress, greetings, transient debugging, or anything meaningless outside this conversation. " +
      "The brain dedupes and supersedes automatically; corrections replace the entries they replace.",
    promptSnippet: "Store durable company knowledge",
    promptGuidelines: [
      "Call brain_remember when you learn something durable, not for routine progress.",
      "When you correct earlier knowledge, store the correction — the old entry is superseded automatically.",
      "One memory per call, one self-contained sentence.",
    ],
    parameters: Type.Object({
      category: Type.Union(
        CATEGORIES.map((c) => Type.Literal(c)) as never,
        { description: CATEGORY_DESCRIPTION },
      ),
      content: Type.String({
        description:
          "The knowledge as one self-contained sentence, understandable without this conversation. " +
          "Example: 'Accounting closes the books on the 5th; requests after the 3rd slip to next month.'",
      }),
      entity: Type.Optional(
        Type.String({
          description:
            "Who or what the memory belongs to: a person's name or an agent name. " +
            "Defaults to the configured self entity.",
        }),
      ),
      kind: Type.Optional(
        Type.Union([Type.Literal("human"), Type.Literal("agent")], {
          description: "Entity kind when creating a new entity. Inferred from configured agent names otherwise.",
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const deps = resolveDeps(ctx.cwd ?? process.cwd());
        const result = await remember(
          { ...deps, provenance: provenanceFor(ctx) },
          params as { category: Category; content: string; entity?: string; kind?: "human" | "agent" },
        );
        if (result.action === "duplicate") {
          return text(`Already known (memory ${result.id}); nothing stored.`);
        }
        if (result.action === "superseded") {
          return text(
            `Stored memory ${result.id} and superseded ${result.superseded_ids.length} earlier entr` +
              `${result.superseded_ids.length === 1 ? "y" : "ies"}: ${result.superseded_ids.join(", ")}.`,
          );
        }
        return text(`Stored memory ${result.id}.`);
      } catch (error) {
        return errorText(error);
      }
    },
  });

  pi.registerTool({
    name: "brain_recall",
    label: "Company Brain Recall",
    description:
      "Search the company brain for knowledge learned anywhere in the company: durable facts, " +
      "mistakes not to repeat, and procedures that already work. Use it before asking a person, " +
      "and before solving something that may already have been solved and corrected.",
    promptSnippet: "Recall company knowledge",
    promptGuidelines: [
      "Call brain_recall before asking how something is done here or repeating a past mistake.",
      "Scope with entity when the knowledge belongs to a specific person or agent.",
    ],
    parameters: Type.Object({
      query: Type.String({ description: "What you want to know. Natural language, specific terms help." }),
      entity: Type.Optional(Type.String({ description: "Only memories belonging to this person or agent." })),
      category: Type.Optional(
        Type.Union(CATEGORIES.map((c) => Type.Literal(c)) as never, { description: CATEGORY_DESCRIPTION }),
      ),
      limit: Type.Optional(Type.Number({ description: "Maximum entries to return. Default 10." })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const deps = resolveDeps(ctx.cwd ?? process.cwd());
        const input = params as { query: string; entity?: string; category?: Category; limit?: number };
        const results = await recall({ db: deps.db, embed: deps.embed }, input);
        if (results.length === 0) return text("No company memory matched.");
        const lines = results.map((hit) => {
          const source = (hit.provenance as { session_id?: string }).session_id;
          return `- [${hit.category}] (${hit.entity}, ${hit.created_at.slice(0, 10)}) ${hit.content}` +
            `${source ? `\n  session: ${source}` : ""}`;
        });
        return text(`${results.length} memor${results.length === 1 ? "y" : "ies"}:\n${lines.join("\n")}`);
      } catch (error) {
        return errorText(error);
      }
    },
  });

  pi.registerTool({
    name: "brain_profile",
    label: "Company Brain Profile",
    description:
      "Everything the company brain knows about one person or agent, grouped by category, newest first. " +
      "Use it when taking over someone's work, or to see what an agent has accumulated.",
    promptSnippet: "Read a person's or agent's profile",
    promptGuidelines: ["Call brain_profile before taking over work a person or another agent was doing."],
    parameters: Type.Object({
      entity: Type.String({ description: "Person or agent name." }),
      category: Type.Optional(
        Type.Union(CATEGORIES.map((c) => Type.Literal(c)) as never, { description: CATEGORY_DESCRIPTION }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      try {
        const deps = resolveDeps(ctx.cwd ?? process.cwd());
        const input = params as { entity: string; category?: Category };
        const result = await profile({ db: deps.db }, input);
        if (result.entries.length === 0) return text(`No company memory for ${result.entity}.`);
        const lines: string[] = [`Profile: ${result.entity}`];
        for (const category of CATEGORIES) {
          const entries = result.entries.filter((entry) => entry.category === category);
          if (entries.length === 0) continue;
          lines.push(`\n## ${category}`);
          for (const entry of entries) lines.push(`- (${entry.created_at.slice(0, 10)}) ${entry.content}`);
        }
        if (result.truncated) lines.push(`\n(truncated at 200 entries)`);
        return text(lines.join("\n"));
      } catch (error) {
        return errorText(error);
      }
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerCompanyBrain(pi);
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/extension.test.ts && npx tsc --noEmit`
Expected: 4 tests PASS, typecheck clean. If `Type.Union(CATEGORIES.map(...))` complains, use the explicit form:

```ts
Type.Union([Type.Literal("fact"), Type.Literal("lesson"), Type.Literal("howto")], { description: CATEGORY_DESCRIPTION })
```

Do this in all three tools, dropping the `as never` casts.

- [ ] **Step 5: Load the extension in pi**

Run: `pi --extension ./extensions/company-brain.ts --help`
Expected: pi starts without an extension load error. Then check the tools are registered by running `pi --extension ./extensions/company-brain.ts` and `/tools` (or asking "list your brain tools") — `brain_remember`, `brain_recall`, `brain_profile` appear.

- [ ] **Step 6: Commit**

```bash
git add extensions/company-brain.ts tests/extension.test.ts
git commit -m "feat: pi extension with the three company brain tools"
```

---

## Task 12: Session parsing and backfill CLI

**Files:**
- Create: `src/session.ts`
- Create: `scripts/backfill.ts`
- Test: `tests/session.test.ts`
- Test: `tests/backfill.test.ts`

- [ ] **Step 1: Write the failing session-parsing test**

`tests/session.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { chunkText, parseSessionText } from "../src/session.js";

const lines = [
  JSON.stringify({ type: "session", version: 3, id: "sess-1", timestamp: "2026-12-01T10:00:00Z", cwd: "/home/arjun/work" }),
  JSON.stringify({ type: "model_change", id: "a", parentId: null, provider: "anthropic", modelId: "claude-x" }),
  JSON.stringify({ type: "message", id: "b", parentId: "a", timestamp: "t", message: { role: "user", content: [{ type: "text", text: "How do we push?" }] } }),
  JSON.stringify({ type: "message", id: "c", parentId: "b", timestamp: "t", message: { role: "assistant", content: [{ type: "text", text: "Run hk.pkl check." }, { type: "tool_use", name: "bash" }] } }),
  JSON.stringify({ type: "message", id: "d", parentId: "c", timestamp: "t", message: { role: "toolResult", content: [{ type: "text", text: "ignored" }] } }),
  "not json at all",
  "",
].join("\n");

describe("parseSessionText", () => {
  it("extracts id, cwd, model and user/assistant text only", () => {
    const doc = parseSessionText(lines, "fallback");
    expect(doc.sessionId).toBe("sess-1");
    expect(doc.cwd).toBe("/home/arjun/work");
    expect(doc.model).toBe("claude-x");
    expect(doc.text).toContain("user: How do we push?");
    expect(doc.text).toContain("assistant: Run hk.pkl check.");
    expect(doc.text).not.toContain("ignored");
  });

  it("falls back to the given id when the header is missing", () => {
    const doc = parseSessionText('{"type":"message","message":{"role":"user","content":"hi"}}', "file-name");
    expect(doc.sessionId).toBe("file-name");
    expect(doc.text).toBe("user: hi");
  });
});

describe("chunkText", () => {
  it("splits on paragraph boundaries under the cap", () => {
    const text = "a".repeat(10) + "\n\n" + "b".repeat(10);
    expect(chunkText(text, 15)).toEqual(["aaaaaaaaaa", "bbbbbbbbbb"]);
  });

  it("returns nothing for empty text", () => {
    expect(chunkText("   ", 100)).toEqual([]);
  });

  it("hard-splits a single oversized paragraph", () => {
    expect(chunkText("x".repeat(25), 10)).toEqual(["xxxxxxxxxx", "xxxxxxxxxx", "xxxxx"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/session.test.ts`
Expected: FAIL — `Failed to resolve import "../src/session.js"`.

- [ ] **Step 3: Write the session parser**

`src/session.ts`:

```ts
export interface SessionDoc {
  sessionId: string;
  cwd: string;
  model: string | null;
  text: string;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type: string; text: string } =>
      !!block && typeof block === "object" && (block as { type?: string }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string",
    )
    .map((block) => block.text)
    .join("\n");
}

/** pi session JSONL → the transcript worth distilling. Invalid lines are skipped. */
export function parseSessionText(raw: string, fallbackId: string): SessionDoc {
  let sessionId = fallbackId;
  let cwd = "";
  let model: string | null = null;
  const parts: string[] = [];

  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (entry.type === "session") {
      if (typeof entry.id === "string") sessionId = entry.id;
      if (typeof entry.cwd === "string") cwd = entry.cwd;
    } else if (entry.type === "model_change") {
      if (typeof entry.modelId === "string") model = entry.modelId;
    } else if (entry.type === "message") {
      const message = entry.message as { role?: string; content?: unknown } | undefined;
      const role = message?.role;
      if (role !== "user" && role !== "assistant") continue;
      const content = textOf(message?.content).trim();
      if (content) parts.push(`${role}: ${content}`);
    }
  }

  return { sessionId, cwd, model, text: parts.join("\n\n") };
}

/** Split on paragraph boundaries, hard-splitting any paragraph over the cap. */
export function chunkText(text: string, maxChars = 60_000): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const paragraph of text.split(/\n{2,}/)) {
    const piece = paragraph.trim();
    if (!piece) continue;
    if (piece.length > maxChars) {
      if (current) { chunks.push(current); current = ""; }
      for (let i = 0; i < piece.length; i += maxChars) chunks.push(piece.slice(i, i + maxChars));
      continue;
    }
    if (current.length + piece.length + 2 > maxChars) { chunks.push(current); current = piece; }
    else current = current ? `${current}\n\n${piece}` : piece;
  }
  if (current) chunks.push(current);
  return chunks;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/session.test.ts`
Expected: 5 tests PASS.

- [ ] **Step 5: Write the failing backfill test**

`tests/backfill.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBackfill } from "../scripts/backfill.js";
import { FakeDb } from "./fakes.js";
import type { BrainConfig } from "../src/config.js";

const cfg: BrainConfig = {
  dsn: "postgres://unused",
  endpoint: "http://llm/v1",
  llmModel: "judge",
  embeddingModel: "embed",
  embeddingDim: 3,
  self: "arjun",
  agentNames: [],
};

function sessionFile(name: string, body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "brain-sess-"));
  const path = join(dir, name);
  writeFileSync(path, body);
  return path;
}

const goodSession = [
  JSON.stringify({ type: "session", id: "sess-1", cwd: "/work", timestamp: "t" }),
  JSON.stringify({ type: "message", message: { role: "user", content: "how do we close books?" } }),
].join("\n");

function deps(distilled: { category: "fact" | "lesson" | "howto"; content: string }[], overrides: Partial<{ db: FakeDb }> = {}) {
  const db =
    overrides.db ??
    new FakeDb((sql) => {
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO memories")) return [{ id: "m1" }];
      return [];
    });
  return {
    db,
    cfg,
    embed: async () => [0.1, 0.2, 0.3],
    judge: async () => ({ action: "insert" as const }),
    distill: async () => distilled,
  };
}

describe("runBackfill", () => {
  it("writes distilled memories with session provenance", async () => {
    const d = deps([{ category: "howto", content: "Close books on the 5th." }]);
    const summary = await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(summary).toEqual({ inserted: 1, superseded: 0, duplicates: 0, failed: 0 });
    const insert = d.db.calls.find((c) => c.sql.includes("INSERT INTO memories"));
    const provenance = JSON.parse(String(insert?.params?.[4]));
    expect(provenance.session_id).toBe("sess-1");
    expect(provenance.machine).toBe("omarchy");
    expect(provenance.cwd).toBe("/work");
  });

  it("writes nothing on a dry run but still reports candidates", async () => {
    const d = deps([{ category: "fact", content: "a" }, { category: "fact", content: "b" }]);
    const summary = await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: true,
      machine: "omarchy",
    });
    expect(summary.inserted).toBe(2);
    expect(d.db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
  });

  it("counts duplicates and supersessions separately", async () => {
    const db = new FakeDb((sql) => {
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("ORDER BY embedding")) return [{ id: "old", content: "old", category: "fact" }];
      if (sql.includes("INSERT INTO memories")) return [{ id: "m9" }];
      return [];
    });
    let call = 0;
    const d = {
      ...deps([{ category: "fact", content: "a" }, { category: "fact", content: "b" }], { db }),
      judge: async () =>
        (call++ === 0 ? { action: "duplicate" as const, id: "old" } : { action: "supersede" as const, ids: ["old"] }),
    };
    const summary = await runBackfill(d, {
      files: [sessionFile("s1.jsonl", goodSession)],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(summary).toEqual({ inserted: 0, superseded: 1, duplicates: 1, failed: 0 });
  });

  it("skips a failed session and rethrows nothing", async () => {
    const d = {
      ...deps([]),
      distill: async () => {
        throw new Error("llm down");
      },
    };
    const summary = await runBackfill(d, {
      files: [sessionFile("bad.jsonl", goodSession)],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(summary.failed).toBe(1);
    expect(summary.inserted).toBe(0);
  });

  it("counts an empty session as neither failed nor inserted", async () => {
    const d = deps([]);
    const summary = await runBackfill(d, {
      files: [sessionFile("empty.jsonl", "")],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
    });
    expect(summary).toEqual({ inserted: 0, superseded: 0, duplicates: 0, failed: 0 });
  });
});
```

- [ ] **Step 6: Run test to verify it fails**

Run: `npx vitest run tests/backfill.test.ts`
Expected: FAIL — `Failed to resolve import "../scripts/backfill.js"`.

- [ ] **Step 7: Write the backfill CLI**

`scripts/backfill.ts`:

```ts
import { globSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename } from "node:path";
import { loadConfig, type BrainConfig } from "../src/config.js";
import { createDb, type Db } from "../src/db.js";
import { createEmbedder, type Embedder } from "../src/embed.js";
import { createDistiller, createJudge, type Distiller, type Judge } from "../src/llm.js";
import { remember } from "../src/remember.js";
import { chunkText, parseSessionText } from "../src/session.js";
import type { Category } from "../src/types.js";

export interface BackfillDeps {
  db: Db;
  cfg: BrainConfig;
  embed: Embedder;
  judge: Judge;
  distill: Distiller;
  log?: (line: string) => void;
}

export interface BackfillOptions {
  files: string[];
  entity: string;
  dryRun: boolean;
  machine: string;
}

export interface BackfillSummary {
  inserted: number;
  superseded: number;
  duplicates: number;
  failed: number;
}

export async function runBackfill(
  deps: BackfillDeps,
  options: BackfillOptions,
): Promise<BackfillSummary> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const summary: BackfillSummary = { inserted: 0, superseded: 0, duplicates: 0, failed: 0 };

  for (const file of options.files) {
    try {
      const doc = parseSessionText(readFileSync(file, "utf8"), basename(file, ".jsonl"));
      const chunks = chunkText(doc.text);
      if (chunks.length === 0) {
        log(`skip ${file}: no transcript text`);
        continue;
      }

      for (const chunk of chunks) {
        const candidates = await deps.distill(chunk);
        for (const candidate of candidates) {
          if (options.dryRun) {
            log(`[dry-run] ${candidate.category}: ${candidate.content}`);
            summary.inserted += 1;
            continue;
          }
          const result = await remember(
            {
              db: deps.db,
              cfg: deps.cfg,
              embed: deps.embed,
              judge: deps.judge,
              provenance: {
                session_id: doc.sessionId,
                machine: options.machine,
                cwd: doc.cwd,
                model: doc.model,
              },
            },
            { category: candidate.category as Category, content: candidate.content, entity: options.entity },
          );
          if (result.action === "inserted") summary.inserted += 1;
          else if (result.action === "superseded") summary.superseded += 1;
          else summary.duplicates += 1;
        }
      }
      log(`ok ${file}: ${doc.sessionId}`);
    } catch (error) {
      summary.failed += 1;
      const message = error instanceof Error ? error.message : String(error);
      log(`failed ${file}: ${message}`);
    }
  }

  return summary;
}

function parseArgs(argv: string[]) {
  const args: { sessions?: string; entity?: string; dryRun: boolean } = { dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--sessions") args.sessions = argv[++i];
    else if (arg === "--entity") args.entity = argv[++i];
    else if (arg === "--dry-run") args.dryRun = true;
  }
  if (!args.sessions) throw new Error("--sessions <glob> is required");
  if (!args.entity) throw new Error("--entity <name> is required");
  return args as { sessions: string; entity: string; dryRun: boolean };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  try {
    const files = globSync(args.sessions).map((file) => String(file)).sort();
    console.log(`backfilling ${files.length} session file(s) for entity ${args.entity}`);
    const summary = await runBackfill(
      {
        db,
        cfg,
        embed: createEmbedder(cfg),
        judge: createJudge(cfg),
        distill: createDistiller(cfg),
      },
      { files, entity: args.entity, dryRun: args.dryRun, machine: hostname() },
    );
    console.log(
      `done: ${summary.inserted} inserted, ${summary.superseded} superseded, ` +
        `${summary.duplicates} duplicate, ${summary.failed} failed`,
    );
  } finally {
    await db.close();
  }
}

const isMain = process.argv[1]?.endsWith("backfill.ts") || process.argv[1]?.endsWith("backfill.js");
if (isMain) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
```

- [ ] **Step 8: Run tests to verify they pass**

Run: `npx vitest run tests/backfill.test.ts && npx tsc --noEmit`
Expected: 5 tests PASS, typecheck clean.

- [ ] **Step 9: Dry-run backfill against real sessions**

Run: `BRAIN_DSN='postgres://brain:<password>@<devserver-tailnet-ip>:5435/brain' BRAIN_ENDPOINT=http://<cachyos-tailnet-ip>:8001/v1 BRAIN_LLM_MODEL=zorro-davidau-3.8-flash-next BRAIN_EMBEDDING_MODEL=embeddinggemma-2 BRAIN_EMBEDDING_DIM=768 BRAIN_SELF=arjun npx tsx scripts/backfill.ts --sessions "$HOME/.pi/agent/sessions/**/*.jsonl" --entity arjun --dry-run 2>&1 | head -40`

Expected: `backfilling N session file(s) for entity arjun` followed by `[dry-run] <category>: <content>` lines. Confirm the candidates are durable knowledge, not chatter. If either model id is gone, list real ids with `curl -s http://<cachyos-tailnet-ip>:8001/v1/models`: the chat model is a `zorro-*` id, the embedding model is `embeddinggemma-*`, and the dimension must be the Task 2 Step 1b number.

- [ ] **Step 10: Commit**

```bash
git add src/session.ts scripts/backfill.ts tests/session.test.ts tests/backfill.test.ts
git commit -m "feat: session parsing and backfill CLI"
```

---

## Task 13: README, configuration, and end-to-end verification

**Files:**
- Create: `README.md`
- Create: `docs/setup.md`

- [ ] **Step 1: Write the README**

`README.md`:

````markdown
# pi-company-brain

One curated memory for the whole company. Humans and agents at the same
level, one Postgres, three pi tools.

## What it stores

Only durable, reusable knowledge, tagged by category:

- `fact` — durable facts, preferences, how things are done here
- `lesson` — a mistake made, and what not to do
- `howto` — a procedure that was done and corrected

Writes are agent-initiated and curated: nothing is captured automatically.
When knowledge is corrected, the old entry is marked superseded and recall
returns the current version.

## Tools

| Tool | Purpose |
|---|---|
| `brain_remember` | Store one memory (deduped and supersession-checked) |
| `brain_recall` | Hybrid search over the whole company brain |
| `brain_profile` | Everything known about one person or agent |

## Setup

See [docs/setup.md](docs/setup.md).

## Development

```bash
npm install
npm test          # unit tests, no database needed
npm run typecheck
```
````

- [ ] **Step 2: Write the setup guide**

`docs/setup.md`:

````markdown
# Setup

## 1. Database

The brain lives in one Postgres with pgvector ≥ 0.8, on devserver:

```bash
ssh zosma@<devserver-tailnet-ip> 'docker run -d --name company-brain-db \
  -e POSTGRES_PASSWORD=<password> -e POSTGRES_USER=brain -e POSTGRES_DB=brain \
  -p <devserver-tailnet-ip>:5435:5432 pgvector/pgvector:0.8.7-pg18-trixie'
```

DSN from any machine on Tailscale: `postgres://brain:<password>@<devserver-tailnet-ip>:5435/brain`

## 2. Settings on every machine

In `~/.pi/agent/settings.json`:

```json
{
  "pi-company-brain": {
    "dsn": "postgres://brain:<password>@<devserver-tailnet-ip>:5435/brain",
    "endpoint": "http://<cachyos-tailnet-ip>:8001/v1",
    "llmModel": "zorro-davidau-3.8-flash-next",
    "embeddingModel": "embeddinggemma-2",
    "embeddingDim": 768,
    "self": "arjun",
    "agentNames": ["pm-agent", "research-agent"]
  }
}
```

List real model ids: `curl -s http://<cachyos-tailnet-ip>:8001/v1/models`. Get the
embedding dimension from the model itself, not from its name:

```bash
curl -s http://<cachyos-tailnet-ip>:8001/v1/embeddings -H 'Content-Type: application/json' \
  -d '{"model":"embeddinggemma-2","input":"dimension probe"}' | jq '.data[0].embedding | length'
```

Env overrides, same names: `BRAIN_DSN`, `BRAIN_ENDPOINT`, `BRAIN_LLM_MODEL`,
`BRAIN_EMBEDDING_MODEL`, `BRAIN_EMBEDDING_DIM`, `BRAIN_SELF`,
`BRAIN_AGENT_NAMES` (comma separated), `BRAIN_GLOBAL_SETTINGS`.

## 3. Migrate

```bash
npm run migrate
```

`embeddingDim` is baked into the schema. Changing the embedding model to one
with a different dimension needs a fresh table (or an `ALTER TABLE` rewrite)
— decide the model before the first write.

## 4. Install the extension

Point pi at the package (or install from git). The extension entry is
`./extensions/company-brain.ts`.

## 5. Seed from existing sessions

```bash
npm run backfill -- --sessions "$HOME/.pi/agent/sessions/**/*.jsonl" \
  --entity arjun --dry-run
```

Drop `--dry-run` once the candidates look right. Run once per machine; all
machines write to the same database.
````

- [ ] **Step 3: Verify the whole loop end to end**

With the real config in place and the schema migrated, in a pi session:

1. Ask the agent to remember: "Remember that accounting closes the books on the 5th; anything after the 3rd slips to next month." → expect `Stored memory <id>.`
2. Ask: "What do we know about accounting close?" → `brain_recall` returns that memory.
3. Ask it to correct it: "Actually books close on the 7th now, not the 5th." → expect `Stored memory <id> and superseded 1 earlier entry: <old id>.`
4. Recall again → only the 7th comes back.
5. `brain_profile arjun` → entries grouped by category, the corrected one present, the superseded one absent.

Run: `psql 'postgres://brain:<password>@<devserver-tailnet-ip>:5435/brain' -c "SELECT category, status, left(content, 60) FROM memories ORDER BY created_at DESC LIMIT 10;"`
Expected: the superseded row shows `status = superseded` and `superseded_by` set.

- [ ] **Step 4: Commit**

```bash
git add README.md docs/setup.md
git commit -m "docs: README and setup guide"
```

---

## Notes for the implementer

- **Spec deviation to watch:** the spec says `brain_remember` returns
  `{action: inserted|duplicate|superseded, ...}`. The tools return text, per
  the pi extension convention (`content: [{type: "text", ...}]`); `details` is
  not used in the MVP. The same verdict values are what `src/remember.ts`
  returns to callers and to the backfill summary.
- **Dimension placeholder:** the spec writes `vector(:dim)`; the plan uses
  `vector(__DIM__)` because `:dim` is ambiguous inside a raw SQL file that a
  plain string replace rewrites. Same mechanism, same behaviour.
- **Backfill batch size:** the spec says ~20k-token batches; the plan chunks at
  60k characters (~15k tokens), i.e. never larger than the spec allows.
- **Rate limiting:** the backfill processes chunks sequentially, so at most one
  distill request and one write path is in flight — that is the MVP's rate
  limit. Add a token bucket only if shared-endpoint contention shows up.
- **Migration smoke test** runs against the real devserver database rather than
  a throwaway local one, because that database is the actual target.
- **`hnsw.iterative_scan`:** spec requires pgvector ≥ 0.8 so filtered vector
  search still fills k rows. It is provisioned at 0.8.7 and the schema sets
  `hnsw.iterative_scan = relaxed_order` on the database (Task 2), so every new
  connection gets it. RRF re-ranks afterwards, so relaxed ordering is fine.
- **`created_at` is selected as `::text`:** node-postgres returns `timestamptz`
  as a `Date`; `FakeDb` returns strings, so tests would not catch the
  difference. Task 13 Step 3 is the real-driver check.
- **Do not** add automatic session-end capture, channel/project entities, or
  ACLs — those are deferred by the spec.
- The backfill is not idempotent across re-runs: it re-distils every file.
  That is accepted for the MVP (run once per machine).
- Postgres client: `pg` was already pulled on devserver as the pgvector image,
  but no JS client is installed in this repo yet — `npm install` in Task 1
  brings it in.
