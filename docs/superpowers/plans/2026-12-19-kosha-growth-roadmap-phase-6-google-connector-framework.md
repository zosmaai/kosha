# Google Connector + Framework (Phase 6 / C2 + C3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Google Workspace becomes a configured, scoped, fail-closed ingestion source — named mailboxes/Drive folders/Chat spaces pull into the existing gated `captureTurns` path — and every source becomes a declarative `sources` config row served by a server-side worker, with an adapter registry so future adapters are PRs, not user code.

**Architecture:** A `sources` table (adapter + entity + JSON config + D0 secret name + cursor) is the single declarative config surface. `src/google.ts` implements service-account domain-wide-delegation auth (JWT via `node:crypto`, no dependency) and four scoped collectors; `src/adapters.ts` is the registry (`google`, `sessions`) behind one `collect()` interface. `scripts/worker.ts` loops enabled sources on an interval, dedupes items through the existing `backfilled_files` sha256 packet mechanism (same as backfill), captures through `captureTurns`, and advances the cursor only on a clean pass. A thin CLI (`scripts/sources.ts`) and signed-in REST API (`/api/sources`) manage rows; credentials go to the D0 store, never to config rows.

**Tech Stack:** TypeScript (ESM, Node 20+), `node:crypto` (RS256 JWT, AES via D0), Postgres (pgvector), vitest (FakeDb — no live DB, no network in tests), Next 16 App Router, Docker Compose.

**Roadmap:** [docs/superpowers/roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md](../roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md)
**Phase:** Phase 6: Google connector + framework (C2 + C3)
**Spec:** [docs/superpowers/specs/2026-12-18-kosha-growth-roadmap-design.md](../specs/2026-12-18-kosha-growth-roadmap-design.md) (§C2, §C3)
**Linear:** ZOS-383 (C2), ZOS-384 (C3)
**Worktree:** `~/code/pi-packages/kosha-phase-6-google-connector-framework` (branch `phase-6-google-connector-framework`, created from main @ 17bfac6)

---

## Context for the implementer

**Setup (before Task 1):**

```bash
cd ~/code/pi-packages/kosha-phase-6-google-connector-framework
git status --short --branch   # expect: ## phase-6-google-connector-framework
```

All commands below run in the worktree root.

**Dependency on Phase 5 (D0):** Tasks 5–7 import `getSecret`/`loadSecretsKey` from `src/secrets.ts`, which lands in the Phase 5 branch (`phase-5-secret-store-opencode-capture`), not yet on main. Before Task 5, rebase onto main **after** Phase 5 merges (`git rebase main`); if Phase 5 is still unmerged and you must proceed, cherry-pick its D0 commits first and say so in the commit message. Tasks 1–4 have no Phase 5 dependency.

**Spec deviation (recorded — needs Arjun's sign-off before Task 6):** spec §C2 says the config API/CLI writes *scopes* to D0's encrypted store. This plan stores `sources.config` (mailbox emails, folder IDs, space names, queries) as plaintext JSONB and encrypts only the service-account key through D0. Rationale: the config is non-secret scope metadata (an email address, a folder id); the credential is the secret. If the spec intends the scopes themselves to be encrypted, wrap `sources.config` through D0 as well before Task 6.

**Current state (read these first — all verified on main @ 17bfac6):**

- `src/capture.ts` — `captureTurns(deps, {text?} | {turns?})`: plain text is chunked internally (`chunkText`, 60k default); three-way outcome `{stored, rejected, unvalidated}`; fail-closed on validator absence/outage. This is the one write path connectors use.
- `scripts/backfill.ts` — the packet pattern this plan mirrors: sha256 pre-check (`SELECT 1 FROM backfilled_files WHERE entity_id=$1 AND sha256=$2 AND NOT failed` → skip), `INSERT ... ON CONFLICT (entity_id, sha256) DO UPDATE ... RETURNING id`, `failed` flag keeps items retryable. Also exports `inferFormat(file, entity)`.
- `src/edges.ts` — `linkStored(db, packetId: string | null, memoryIds: string[]): Promise<void>` (best effort; a lost edge never fails the run — same as `/api/capture`).
- `src/remember.ts` — `remember(deps: {db, cfg, embed, judge, provenance}, input: {category, content, entity?})`; `Provenance = {session_id, machine, cwd, model, by?, dedup, validation?}`; dedup by content judge (`action: "duplicate"`), so reprocessing is harmless.
- `src/decision-deps.ts` — `createDecisionDeps(cfg)` returns `{judge?, validate}`; without a decision endpoint `validate` is the chat-LLM fallback validator (`src/validator.ts`). Worker wiring mirrors `web/src/lib/kosha.ts` `koshaDeps()`.
- `src/schema.sql` — additive `CREATE TABLE IF NOT EXISTS` tables only (`entities`, `memories`, `agent_tokens`, `backfilled_files`, `memory_edges`); ends with the HNSW `DO $$` block. New tables go before that block.
- `scripts/migrate.ts` — `runMigrations` = app-only, one-shot (Dockerfile CMD runs `npm run migrate` before `npm start`). The worker never migrates (spec §D1 rule).
- `tests/fakes.ts` — `FakeDb(handler)`: records `{sql, params}`; `handler(sql, params)` returns rows. `tests/backfill.test.ts` shows the stub-deps pattern (`embed: async () => [0.1,0.2,0.3]`, `judge: async () => ({action:"insert"})`, `distill: async () => candidates`).
- `web/src/lib/http.ts` — `json(body, status?)`, `errorResponse(err)` (BadInput/UserInputError → 400, everything else → 500). `web/src/lib/validate.ts` exports `BadInput`. `web/src/lib/session.ts` exports `getUser(headers)`; `web/src/lib/kosha.ts` exports `koshaDeps()` (cached `{cfg, db, embed, judge, distill, validate, ...}`). Routes gate on `getUser` (no role system — any signed-in user manages config, same as `/api/users`).
- `web/src/app/api/users/[id]/route.ts` — Next 16 dynamic-route pattern: `ctx: { params: Promise<{ id: string }> }`.
- `docker-compose.yml` — services `db` (pgvector) + `app` (build `.`, `/data` secrets volume, env from `.env`). Worker is a third service: same image, different command, no port, no `/data` mount.
- `package.json` scripts use `tsx` (`migrate`, `backfill`, `bench`); `npm test` = root vitest + web vitest; `npm run typecheck` = both workspaces.
- `src/session.ts` — `parseSessionText/parseClaudeText/parseOpencodeText(raw, fallbackId) → SessionDoc` (`{text, sessionId, cwd, model}`), `chunkText`.
- `src/entities.ts` — `normalizeName(name)` (trim/lowercase/collapse); entity rows are keyed by normalized name.
- D0 (Phase 5, `src/secrets.ts`): `loadSecretsKey(env?)` (env `KOSHA_SECRETS_KEY`, 64 hex), `setSecret(db, key, name, value)`, `getSecret(db, key, name) → string | undefined`.

**Invariants this phase must not break (AGENTS.md / spec):**

- Curated, not a firehose: no raw emails/docs/chats are stored — only validator-kept insights; `backfilled_files` packets carry sha256 + ref, never content.
- Fail-closed ingest: everything goes through `captureTurns`; validator outage → nothing stored, cursor held, retry next tick.
- No hard deletes: a source is disabled (`enabled=false`), never deleted.
- `KOSHA_ALLOWED_DOMAINS` stays the login gate only — never content filtering. Scopes are explicit: no config = nothing ingests.
- Migrations run app-only; the worker never migrates.

**Run tests:** `npm test` (root vitest, then web workspace). Single file: `npx vitest run tests/<file>.test.ts`. Typecheck: `npm run typecheck`.

---

## File structure

| File | Action | Responsibility |
|---|---|---|
| `src/schema.sql` | Modify | Additive `sources` table (before the HNSW block) |
| `src/sources.ts` | Create | `SourceRow` type, `SourceConfigError`, row accessors (list/insert/update/run-state/prefix/get), `entityExists` |
| `src/google.ts` | Create | Service-account JWT auth + config parsing + Gmail/Drive/Chat collectors + `googleAdapter` |
| `src/adapters.ts` | Create | `SourceItem`/`CollectResult`/`Adapter`/`AdapterDeps` interfaces, `sessionsAdapter`, `ADAPTERS` registry |
| `scripts/worker.ts` | Create | Interval loop: enabled sources → `collect` → packet dedupe → `captureTurns` → `linkStored` → cursor |
| `scripts/sources.ts` | Create | CLI: `list` / `add` / `enable` / `disable` / `store-key` |
| `web/src/lib/sources.ts` | Create | `parseSourceInput` / `parseSourcePatch` (BadInput validation) |
| `web/src/app/api/sources/route.ts` | Create | `GET` list, `POST` create (signed-in) |
| `web/src/app/api/sources/[id]/route.ts` | Create | `PATCH` update (signed-in) |
| `docker-compose.yml` | Modify | `worker` service; `KOSHA_SECRETS_KEY` on `app` + `worker` |
| `package.json` | Modify | `"worker"`, `"sources"` scripts |
| `docs/connectors-runbook.md` | Modify | "Server-side sources (worker)" section |
| `docs/setup.md` | Modify | §3 worker env note |
| `tests/sources.test.ts` | Create | Accessor SQL/params via FakeDb |
| `tests/google.test.ts` | Create | JWT signing/verification, token exchange, collectors, cursors, caps (fakeFetch) |
| `tests/adapters.test.ts` | Create | Registry shape, sessions staging collect, google secret requirement |
| `tests/worker.test.ts` | Create | `runSource`/`tick` with a fake adapter + FakeDb |
| `tests/sources-cli.test.ts` | Create | `runCli` add/enable/disable/store-key against FakeDb |
| `web/src/lib/sources.test.ts` | Create | Parser validation cases |

---

### Task 1: `sources` table + accessors

**Files:**
- Modify: `src/schema.sql` (insert before the `-- Filtered HNSW search` comment block)
- Create: `src/sources.ts`
- Test: `tests/sources.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/sources.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { entityExists, findSourceByPrefix, getSource, insertSource, listSources, setSourceRunState, updateSource } from "../src/sources";
import { FakeDb } from "./fakes";

const row = {
  id: "s1",
  adapter: "google",
  entity: "someone",
  config: { mailboxes: [] },
  secret: null,
  enabled: true,
  cursor: {},
  last_run_at: null,
  last_error: null,
};

describe("sources accessors", () => {
  it("listSources selects all rows, or only enabled when asked", async () => {
    const db = new FakeDb(() => [row]);
    expect(await listSources(db)).toHaveLength(1);
    expect(await listSources(db, true)).toHaveLength(1);
    expect(db.calls[0].sql).toContain("FROM sources");
    expect(db.calls[0].sql).not.toContain("WHERE enabled");
    expect(db.calls[1].sql).toContain("WHERE enabled");
  });

  it("insertSource stringifies config and defaults secret/enabled", async () => {
    const db = new FakeDb(() => [row]);
    await insertSource(db, { adapter: "google", entity: "someone", config: { mailboxes: [{ email: "a@b.c" }] } });
    const call = db.calls[0];
    expect(call.sql).toContain("INSERT INTO sources");
    expect(call.params).toEqual(["google", "someone", JSON.stringify({ mailboxes: [{ email: "a@b.c" }] }), null, false]);
  });

  it("updateSource builds SET clauses only for provided fields", async () => {
    const db = new FakeDb(() => [row]);
    await updateSource(db, "s1", { enabled: false });
    const call = db.calls[0];
    expect(call.sql).toContain("enabled = $1");
    expect(call.sql).toContain("updated_at = now()");
    expect(call.params).toEqual([false, "s1"]);
  });

  it("setSourceRunState advances cursor only when provided, stamps last_run_at, records error", async () => {
    const db = new FakeDb();
    await setSourceRunState(db, "s1", { cursor: { gmail: { "a@b.c": 100 } }, error: null });
    expect(db.calls[0].sql).toContain("cursor = $1");
    expect(db.calls[0].sql).toContain("last_run_at = now()");
    expect(db.calls[0].params).toEqual([JSON.stringify({ gmail: { "a@b.c": 100 } }), null, "s1"]);
    const db2 = new FakeDb();
    await setSourceRunState(db2, "s1", { error: "boom" });
    expect(db2.calls[0].sql).not.toContain("cursor =");
    expect(db2.calls[0].params).toEqual(["boom", "s1"]);
  });

  it("findSourceByPrefix uses a LIKE prefix; getSource is exact", async () => {
    const db = new FakeDb(() => [row]);
    await findSourceByPrefix(db, "s1");
    expect(db.calls[0].sql).toContain("id::text LIKE $1");
    expect(db.calls[0].params).toEqual(["s1%"]);
    await getSource(db, "s1");
    expect(db.calls[1].sql).toContain("WHERE id = $1");
  });

  it("entityExists checks the entities table by normalized name", async () => {
    const db = new FakeDb((sql) => (sql.includes("FROM entities") ? [{ "?column?": 1 }] : []));
    expect(await entityExists(db, "someone")).toBe(true);
    expect(await entityExists(new FakeDb(), "ghost")).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/sources.test.ts`
Expected: FAIL — cannot resolve `../src/sources`.

- [ ] **Step 3: Add the table to the schema**

In `src/schema.sql`, insert immediately before the `-- Filtered HNSW search requires...` comment block (the last block, before `DO $$ BEGIN`):

```sql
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
  cursor      jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_run_at timestamptz,
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sources_enabled ON sources (enabled) WHERE enabled;
```

- [ ] **Step 4: Create `src/sources.ts`**

```ts
import type { Db } from "./db";

/** Config-validation error for source rows (bad adapter config shape). */
export class SourceConfigError extends Error {}

export interface SourceRow {
  id: string;
  adapter: string;
  entity: string;
  config: Record<string, unknown>;
  secret: string | null;
  enabled: boolean;
  cursor: Record<string, unknown>;
  last_run_at: string | null;
  last_error: string | null;
}

const COLUMNS = "id, adapter, entity, config, secret, enabled, cursor, last_run_at, last_error";

export async function listSources(db: Db, enabledOnly = false): Promise<SourceRow[]> {
  const rows = await db.query<SourceRow>(
    `SELECT ${COLUMNS} FROM sources ${enabledOnly ? "WHERE enabled" : ""} ORDER BY adapter, entity`,
  );
  return rows.map((row) => ({ ...row, config: row.config ?? {}, cursor: row.cursor ?? {} }));
}

export async function insertSource(
  db: Db,
  input: { adapter: string; entity: string; config: Record<string, unknown>; secret?: string; enabled?: boolean },
): Promise<SourceRow> {
  const rows = await db.query<SourceRow>(
    `INSERT INTO sources (adapter, entity, config, secret, enabled)
     VALUES ($1, $2, $3::jsonb, $4, $5)
     RETURNING ${COLUMNS}`,
    [input.adapter, input.entity, JSON.stringify(input.config), input.secret ?? null, input.enabled ?? false],
  );
  return rows[0];
}

export async function updateSource(
  db: Db,
  id: string,
  patch: { config?: Record<string, unknown>; secret?: string | null; enabled?: boolean },
): Promise<SourceRow | null> {
  const sets: string[] = ["updated_at = now()"];
  const params: unknown[] = [];
  if (patch.config !== undefined) {
    params.push(JSON.stringify(patch.config));
    sets.push(`config = $${params.length}::jsonb`);
  }
  if (patch.secret !== undefined) {
    params.push(patch.secret);
    sets.push(`secret = $${params.length}`);
  }
  if (patch.enabled !== undefined) {
    params.push(patch.enabled);
    sets.push(`enabled = $${params.length}`);
  }
  params.push(id);
  const rows = await db.query<SourceRow>(
    `UPDATE sources SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING ${COLUMNS}`,
    params,
  );
  return rows[0] ?? null;
}

/** Post-run bookkeeping. The cursor advances only when `cursor` is provided
 *  (a clean pass); `error` records the failure (null clears it). Every attempt
 *  stamps last_run_at. */
export async function setSourceRunState(
  db: Db,
  id: string,
  state: { cursor?: Record<string, unknown>; error?: string | null },
): Promise<void> {
  const params: unknown[] = [];
  const sets: string[] = [];
  if (state.cursor !== undefined) {
    params.push(JSON.stringify(state.cursor));
    sets.push(`cursor = $${params.length}::jsonb`);
  }
  params.push(state.error ?? null);
  sets.push(`last_error = $${params.length}`);
  params.push(id);
  await db.query(`UPDATE sources SET ${sets.join(", ")}, last_run_at = now() WHERE id = $${params.length}`, params);
}

export async function findSourceByPrefix(db: Db, prefix: string): Promise<SourceRow[]> {
  return db.query<SourceRow>(`SELECT ${COLUMNS} FROM sources WHERE id::text LIKE $1 ORDER BY created_at`, [
    `${prefix}%`,
  ]);
}

export async function getSource(db: Db, id: string): Promise<SourceRow | null> {
  const rows = await db.query<SourceRow>(`SELECT ${COLUMNS} FROM sources WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function entityExists(db: Db, entity: string): Promise<boolean> {
  const rows = await db.query("SELECT 1 FROM entities WHERE name = $1", [entity]);
  return rows.length > 0;
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/sources.test.ts`
Expected: PASS (6 tests). Then `npm test` — full suite green (`tests/migrate.test.ts` uses `toContain` assertions; the new table does not disturb it).

- [ ] **Step 6: Typecheck and commit**

Run: `npm run typecheck`
Expected: clean.

```bash
git add src/schema.sql src/sources.ts tests/sources.test.ts
git commit -m "feat(sources): declarative source-instance table + accessors (C2/C3)"
```

---

### Task 2: Google service-account auth + config parsing

**Files:**
- Create: `src/google.ts`
- Test: `tests/google.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/google.test.ts`:

```ts
import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  GoogleAuthError,
  parseGoogleConfig,
  parseServiceAccount,
  serviceAccountJwt,
  serviceAccountToken,
  TOKEN_URI,
  type ServiceAccount,
} from "../src/google";
import { SourceConfigError } from "../src/sources";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const sa: ServiceAccount = { clientEmail: "bot@corp.iam.gserviceaccount.com", privateKey: privateKey as string };

function decodeJwt(jwt: string): { header: Record<string, unknown>; claims: Record<string, unknown>; signature: string } {
  const [header, claims, signature] = jwt.split(".");
  return {
    header: JSON.parse(Buffer.from(header, "base64url").toString("utf8")),
    claims: JSON.parse(Buffer.from(claims, "base64url").toString("utf8")),
    signature,
  };
}

describe("service account auth", () => {
  it("parses a well-formed key and rejects malformed ones", () => {
    expect(parseServiceAccount(JSON.stringify({ client_email: "a@b.com", private_key: sa.privateKey }))).toEqual(sa);
    expect(() => parseServiceAccount("not json")).toThrow(GoogleAuthError);
    expect(() => parseServiceAccount(JSON.stringify({ private_key: sa.privateKey }))).toThrow(/client_email/);
    expect(() => parseServiceAccount(JSON.stringify({ client_email: "a@b.com" }))).toThrow(/private_key/);
  });

  it("signs a verifiable RS256 JWT with iss/scope/aud/exp and optional sub", () => {
    const jwt = serviceAccountJwt(sa, ["scope-a", "scope-b"], "someone@corp.com", 1000);
    const unsigned = jwt.slice(0, jwt.lastIndexOf("."));
    const signature = jwt.slice(jwt.lastIndexOf(".") + 1);
    const { header, claims } = decodeJwt(jwt);
    expect(header).toEqual({ alg: "RS256", typ: "JWT" });
    expect(claims).toMatchObject({ iss: sa.clientEmail, scope: "scope-a scope-b", aud: TOKEN_URI, exp: 4600, iat: 1000, sub: "someone@corp.com" });
    expect(createVerify("RSA-SHA256").update(unsigned).verify(publicKey, signature, "base64url")).toBe(true);
    // No sub when no subject is given.
    expect(decodeJwt(serviceAccountJwt(sa, ["s"], undefined, 1000)).claims.sub).toBeUndefined();
  });

  it("exchanges the assertion for an access token and fails loudly otherwise", async () => {
    // The token body is URL-encoded form data, not JSON — a local stub,
    // not tests/fakes.ts fakeFetch (which JSON-parses bodies).
    const requests: { url: string; body: URLSearchParams }[] = [];
    const impl = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), body: init?.body as URLSearchParams });
      return Response.json({ access_token: "tok-1" });
    }) as typeof fetch;
    expect(await serviceAccountToken(sa, ["scope-a"], impl)).toBe("tok-1");
    expect(requests[0].url).toBe(TOKEN_URI);
    expect(requests[0].body.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    expect(decodeJwt(requests[0].body.get("assertion")!).claims.iss).toBe(sa.clientEmail);
    const failing = (async () => new Response("{}", { status: 400 })) as typeof fetch;
    await expect(serviceAccountToken(sa, ["s"], failing)).rejects.toThrow(GoogleAuthError);
  });
});

describe("parseGoogleConfig", () => {
  it("accepts the three scope lists and normalizes emails", () => {
    expect(
      parseGoogleConfig({
        mailboxes: [{ email: "Someone@Corp.com", entity: " someone ", query: "label:team" }],
        folders: [{ id: "folder-1" }],
        spaces: [{ name: "spaces/AAAA" }],
      }),
    ).toEqual({
      mailboxes: [{ email: "someone@corp.com", entity: "someone", query: "label:team" }],
      folders: [{ id: "folder-1" }],
      spaces: [{ name: "spaces/AAAA" }],
    });
  });

  it("accepts an empty config (explicit scope rule: nothing ingests)", () => {
    expect(parseGoogleConfig({})).toEqual({ mailboxes: [], folders: [], spaces: [] });
  });

  it("rejects unknown keys and malformed entries loudly", () => {
    expect(() => parseGoogleConfig([])).toThrow(SourceConfigError);
    expect(() => parseGoogleConfig({ domains: ["corp.com"] })).toThrow(/unknown key "domains"/);
    expect(() => parseGoogleConfig({ mailboxes: [{ email: "not-an-email" }] })).toThrow(/email/i);
    expect(() => parseGoogleConfig({ mailboxes: [{ email: "a@b.c", entity: "  " }] })).toThrow(/entity/);
    expect(() => parseGoogleConfig({ mailboxes: [{ email: "a@b.c", query: "x".repeat(501) }] })).toThrow(/query/);
    expect(() => parseGoogleConfig({ folders: [{ id: "" }] })).toThrow(/id/);
    expect(() => parseGoogleConfig({ spaces: [{ name: "AAA" }] })).toThrow(/spaces\//);
    expect(() => parseGoogleConfig({ mailboxes: "no" })).toThrow(/array/);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/google.test.ts`
Expected: FAIL — cannot resolve `../src/google`.

- [ ] **Step 3: Create `src/google.ts`**

```ts
import { createSign } from "node:crypto";
import { SourceConfigError } from "./sources";

export const TOKEN_URI = "https://oauth2.googleapis.com/token";

/** The four read scopes the admin authorizes for domain-wide delegation. */
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/chat.spaces.readonly",
  "https://www.googleapis.com/auth/chat.messages.readonly",
] as const;

const GMAIL_SCOPE = GOOGLE_SCOPES[0];
const DRIVE_SCOPE = GOOGLE_SCOPES[1];
const CHAT_SCOPES = [GOOGLE_SCOPES[2], GOOGLE_SCOPES[3]];

export class GoogleAuthError extends Error {}
export class GoogleApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface ServiceAccount {
  clientEmail: string;
  privateKey: string;
}

export function parseServiceAccount(json: string): ServiceAccount {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(json) as Record<string, unknown>;
  } catch {
    throw new GoogleAuthError("service account key is not valid JSON");
  }
  const clientEmail = parsed.client_email;
  const privateKey = parsed.private_key;
  if (typeof clientEmail !== "string" || !clientEmail.includes("@")) {
    throw new GoogleAuthError("service account key: client_email missing");
  }
  if (typeof privateKey !== "string" || !privateKey.includes("BEGIN PRIVATE KEY")) {
    throw new GoogleAuthError("service account key: private_key missing");
  }
  return { clientEmail, privateKey };
}

function b64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

/** RS256 assertion for the JWT-bearer grant. `subject` enables domain-wide
 *  delegation impersonation (Gmail per-mailbox). Exported for tests. */
export function serviceAccountJwt(sa: ServiceAccount, scopes: string[], subject?: string, now = Math.floor(Date.now() / 1000)): string {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  // NumericDate claims stay numbers (JWT spec), not strings.
  const claims: Record<string, string | number> = {
    iss: sa.clientEmail,
    scope: scopes.join(" "),
    aud: TOKEN_URI,
    exp: now + 3600,
    iat: now,
  };
  if (subject) claims.sub = subject;
  const unsigned = `${header}.${b64url(JSON.stringify(claims))}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(sa.privateKey);
  return `${unsigned}.${b64url(signature)}`;
}

export async function serviceAccountToken(sa: ServiceAccount, scopes: string[], fetchImpl: typeof fetch = fetch, subject?: string): Promise<string> {
  const assertion = serviceAccountJwt(sa, scopes, subject);
  const res = await fetchImpl(TOKEN_URI, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  if (!res.ok) throw new GoogleAuthError(`token exchange failed: HTTP ${res.status}`);
  const body = (await res.json()) as { access_token?: string };
  if (!body.access_token) throw new GoogleAuthError("token exchange returned no access_token");
  return body.access_token;
}

export interface GoogleMailbox {
  email: string;
  /** Per-mailbox entity override (spec §C2: each mailbox maps to an entity). */
  entity?: string;
  /** Optional label/query filter; also the difference between "query once"
   *  and "new mail only" first-run semantics. */
  query?: string;
}

export interface GoogleConfig {
  mailboxes: GoogleMailbox[];
  folders: { id: string }[];
  spaces: { name: string }[];
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SPACE_RE = /^spaces\/[^/\s]+$/;

function objectList(value: unknown, field: string): Record<string, unknown>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new SourceConfigError(`google config: ${field} must be an array`);
  return value.map((item, i) => {
    if (item === null || typeof raw !== "object" || Array.isArray(item)) {
      throw new SourceConfigError(`google config: ${field}[${i}] must be an object`);
    }
    return item as Record<string, unknown>;
  });
}

function rejectUnknownKeys(item: Record<string, unknown>, field: string, allowed: string[]): void {
  for (const key of Object.keys(item)) {
    if (!allowed.includes(key)) throw new SourceConfigError(`google config: ${field} has unknown key "${key}"`);
  }
}

export function parseGoogleConfig(raw: unknown): GoogleConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SourceConfigError("google config must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  rejectUnknownKeys(obj, "root", ["mailboxes", "folders", "spaces"]);
  const mailboxes: GoogleMailbox[] = objectList(obj.mailboxes, "mailboxes").map((m, i) => {
    rejectUnknownKeys(m, `mailboxes[${i}]`, ["email", "entity", "query"]);
    const email = m.email;
    if (typeof email !== "string" || !EMAIL_RE.test(email)) {
      throw new SourceConfigError(`google config: mailboxes[${i}].email must be an email address`);
    }
    if (m.entity !== undefined && (typeof m.entity !== "string" || !m.entity.trim())) {
      throw new SourceConfigError(`google config: mailboxes[${i}].entity must be a non-empty string`);
    }
    if (m.query !== undefined && (typeof m.query !== "string" || m.query.length > 500)) {
      throw new SourceConfigError(`google config: mailboxes[${i}].query must be a string of at most 500 characters`);
    }
    return {
      email: email.toLowerCase(),
      ...(m.entity ? { entity: (m.entity as string).trim().toLowerCase() } : {}),
      ...(m.query ? { query: m.query as string } : {}),
    };
  });
  const folders = objectList(obj.folders, "folders").map((f, i) => {
    rejectUnknownKeys(f, `folders[${i}]`, ["id"]);
    if (typeof f.id !== "string" || !f.id.trim() || f.id.length > 200) {
      throw new SourceConfigError(`google config: folders[${i}].id must be a non-empty string (at most 200 chars)`);
    }
    return { id: f.id.trim() };
  });
  const spaces = objectList(obj.spaces, "spaces").map((s, i) => {
    rejectUnknownKeys(s, `spaces[${i}]`, ["name"]);
    if (typeof s.name !== "string" || !SPACE_RE.test(s.name)) {
      throw new SourceConfigError(`google config: spaces[${i}].name must look like "spaces/xxxxxxxx"`);
    }
    return { name: s.name };
  });
  return { mailboxes, folders, spaces };
}
```

Fix the typo in `objectList` while writing: the item check must read `if (item === null || typeof item !== "object" || Array.isArray(item))`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/google.test.ts`
Expected: PASS (6 tests; the RSA keygen test takes ~0.1–0.5s).

- [ ] **Step 5: Typecheck and commit**

Run: `npm run typecheck`
Expected: clean.

```bash
git add src/google.ts tests/google.test.ts
git commit -m "feat(google): service-account JWT auth + scoped config parsing (C2)"
```

---

### Task 3: Google collectors (Gmail, Drive/Docs, Chat)

**Files:**
- Modify: `src/google.ts` (append collectors + adapter)
- Test: `tests/google.test.ts` (append)

- [ ] **Step 1: Write the failing tests**

Append to `tests/google.test.ts` (add imports: `collectChat, collectDrive, collectGmail, googleAdapter, ITEM_MAX_CHARS, type GoogleCursor` from `../src/google`, and `type SourceRow` from `../src/sources`):

```ts
function response(body: unknown, init?: { status?: number; text?: string }): Response {
  if (init?.text !== undefined) {
    return new Response(init.text, { status: init.status ?? 200, headers: { "content-type": "text/plain" } });
  }
  return Response.json(body, { status: init?.status ?? 200 });
}

/** Routes fetches by URL substring; records every URL for assertions.
 *  Needles are substrings: use `messages?` (not `messages`) so full-message
 *  URLs (`/messages/{id}?format=full`) never match the list route. */
function routingFetch(routes: [string, (url: URL, init?: RequestInit) => Response | Promise<Response>][]): {
  impl: typeof fetch;
  urls: string[];
} {
  const urls: string[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    urls.push(url.toString());
    for (const [needle, handler] of routes) {
      if (url.toString().includes(needle)) return handler(url, init);
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
  return { impl, urls };
}

const tokenRoute: [string, () => Response] = ["oauth2.googleapis.com", () => response({ access_token: "tok" })];

describe("collectGmail", () => {
  const message = {
    id: "m1",
    internalDate: "1700000000000",
    snippet: "snippet text",
    payload: {
      headers: [
        { name: "From", value: "a@corp.com" },
        { name: "To", value: "b@corp.com" },
        { name: "Subject", value: "Quarter close" },
        { name: "Date", value: "Mon, 01 Jan 2024" },
      ],
      parts: [{ mimeType: "text/plain", body: { data: Buffer.from("the body").toString("base64url") } }],
    },
  };

  it("lists with after:/query, fetches full messages, maps entity overrides, truncates", async () => {
    const { impl, urls } = routingFetch([
      tokenRoute,
      ["messages?", (url) => response(url.searchParams.has("pageToken") ? { messages: [] } : { messages: [{ id: "m1" }] })],
      ["format=full", () => response(message)],
    ]);
    // Normalization lives in parseGoogleConfig, not the collector: pass the
    // normalized entity here.
    const result = await collectGmail(sa, [{ email: "someone@corp.com", entity: "someone", query: "label:team" }], {}, { fetchImpl: impl, log: () => {} });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ ref: "gmail:someone@corp.com:m1", entity: "someone", text: expect.stringContaining("Subject: Quarter close") });
    expect(result.items[0].text).toContain("the body");
    const listUrl = urls.find((u) => u.includes("/messages?"))!;
    expect(listUrl).toContain("q=label%3Ateam");
    // First run WITH a query: no after: filter (query runs once).
    expect(decodeURIComponent(listUrl)).not.toContain("after:");
    expect(result.cursor).toEqual({ "someone@corp.com": 1700000000 });
  });

  it("first run WITHOUT a query ingests nothing (cursor = now) — no firehose", async () => {
    let listed = 0;
    const { impl } = routingFetch([
      tokenRoute,
      ["messages", (url) => {
        listed++;
        expect(decodeURIComponent(url.toString())).toMatch(/after:\d+/);
        return response({ messages: [] });
      }],
    ]);
    const before = Math.floor(Date.now() / 1000);
    const result = await collectGmail(sa, [{ email: "someone@corp.com" }], {}, { fetchImpl: impl, log: () => {} });
    expect(listed).toBe(1);
    expect(result.items).toHaveLength(0);
    expect(result.cursor["someone@corp.com"]).toBeGreaterThanOrEqual(before);
  });

  it("an existing cursor adds after: and keeps the watermark when nothing newer arrives", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["messages", (url) => {
        expect(decodeURIComponent(url.toString())).toContain("after:1700000000");
        return response({ messages: [{ id: "m1" }] });
      }],
      ["format=full", () => response({ ...message, internalDate: "1690000000000" })],
    ]);
    const result = await collectGmail(
      sa,
      [{ email: "someone@corp.com" }],
      { gmail: { "someone@corp.com": 1700000000 } } satisfies GoogleCursor,
      { fetchImpl: impl, log: () => {} },
    );
    expect(result.cursor["someone@corp.com"]).toBe(1700000000);
  });

  it("caps at 5 pages per tick per mailbox", async () => {
    let pages = 0;
    const { impl } = routingFetch([
      tokenRoute,
      ["messages?", () => {
        pages++;
        return pages <= 5
          ? response({ messages: [{ id: `m${pages}` }], nextPageToken: `p${pages + 1}` })
          : response({ messages: [] });
      }],
      ["format=full", () => response(message)],
    ]);
    const result = await collectGmail(sa, [{ email: "a@b.c" }], {}, { fetchImpl: impl, log: () => {} });
    expect(pages).toBe(5);
    expect(result.items).toHaveLength(5);
  });

  it("falls back to snippet when no text/plain part exists", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["messages?", () => response({ messages: [{ id: "m1" }] })],
      ["format=full", () => response({ ...message, payload: { headers: message.payload.headers, parts: [] } })],
    ]);
    const result = await collectGmail(sa, [{ email: "a@b.c" }], {}, { fetchImpl: impl, log: () => {} });
    expect(result.items[0].text).toContain("snippet text");
  });

  it("a >5-page backlog is capped; the drain stores newest as the provisional watermark", async () => {
    let pages = 0;
    const tsById: Record<string, string> = {
      m1: "1700000000000",
      m2: "1690000000000",
      m3: "1680000000000",
      m4: "1670000000000",
      m5: "1660000000000",
    };
    const { impl } = routingFetch([
      tokenRoute,
      ["messages?", () => {
        pages++;
        return response({ messages: [{ id: `m${pages}` }], nextPageToken: `p${pages + 1}` });
      }],
      ["format=full", (url) => response({ ...message, internalDate: tsById[url.pathname.split("/").pop() ?? ""] ?? message.internalDate })],
    ]);
    const result = await collectGmail(sa, [{ email: "a@b.c" }], {}, { fetchImpl: impl, log: () => {} });
    expect(pages).toBe(5);
    expect(result.items).toHaveLength(5);
    expect(result.failed).toBe(0);
    // Capped: the cursor lands on the NEWEST message (the provisional
    // watermark) and the drain stores {q, pageToken, newest, oldest, since}.
    // Writing the oldest processed ts instead re-anchors the next tick's
    // day-granular after: on the newest window and loops forever.
    expect(result.cursor["a@b.c"]).toBe(1700000000);
    expect(result.drains["a@b.c"]).toMatchObject({ pageToken: "p6", newest: 1700000000, oldest: 1660000000 });
  });

  it("a per-message fetch failure counts as failed and holds the cursor", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["messages?", () => response({ messages: [{ id: "m1" }, { id: "m2" }] })],
      ["format=full", (url) => (url.pathname.endsWith("/m1") ? response({ error: { code: 500 } }, { status: 500 }) : response(message))],
    ]);
    const result = await collectGmail(
      sa,
      [{ email: "a@b.c" }],
      { gmail: { "a@b.c": 100 } } satisfies GoogleCursor,
      { fetchImpl: impl, log: () => {} },
    );
    expect(result.failed).toBe(1);
    expect(result.cursor["a@b.c"]).toBe(100); // held, not advanced past the failure
  });

  it("reads single-part text/plain bodies (payload.body.data)", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["messages?", () => response({ messages: [{ id: "m1" }] })],
      ["format=full", () => response({ ...message, payload: { headers: message.payload.headers, body: { data: Buffer.from("single part body").toString("base64url") } } })],
    ]);
    const result = await collectGmail(sa, [{ email: "a@b.c" }], {}, { fetchImpl: impl, log: () => {} });
    expect(result.items[0].text).toContain("single part body");
  });
});

describe("collectDrive", () => {
  const file = { id: "f1", name: "Playbook", mimeType: "application/vnd.google-apps.document", modifiedTime: "2024-01-01T00:00:00Z" };

  it("lists folder members (allDrives), exports Docs as text, skips other types", async () => {
    const { impl, urls } = routingFetch([
      tokenRoute,
      ["/files?", (url) => {
        expect(url.searchParams.get("q")).toContain("'folder-1' in parents");
        expect(url.searchParams.get("corpora")).toBe("allDrives");
        return response({ files: [file, { id: "f2", name: "pic.png", mimeType: "image/png", modifiedTime: file.modifiedTime }] });
      }],
      ["/export", () => response(undefined, { text: "exported doc text" })],
    ]);
    const result = await collectDrive(sa, [{ id: "folder-1" }], {}, { fetchImpl: impl, log: () => {} });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ ref: "drive:f1", text: expect.stringContaining("Doc: Playbook") });
    expect(result.items[0].text).toContain("exported doc text");
    expect(result.skipped).toBe(1);
    expect(result.cursor).toEqual({ "folder-1": "2024-01-01T00:00:00Z" });
    expect(urls.some((u) => u.includes("/export"))).toBe(true);
  });

  it("reads text/plain files directly and applies the modifiedTime cursor", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["/files?", (url) => {
        expect(url.searchParams.get("q")).toContain("modifiedTime > '2024-01-01T00:00:00Z'");
        return response({ files: [{ id: "f3", name: "notes.txt", mimeType: "text/plain", modifiedTime: "2024-02-01T00:00:00Z" }] });
      }],
      ["alt=media", () => response(undefined, { text: "plain body" })],
    ]);
    const result = await collectDrive(
      sa,
      [{ id: "folder-1" }],
      { drive: { "folder-1": "2024-01-01T00:00:00Z" } } satisfies GoogleCursor,
      { fetchImpl: impl, log: () => {} },
    );
    expect(result.items[0].text).toContain("plain body");
    expect(result.cursor["folder-1"]).toBe("2024-02-01T00:00:00Z");
  });

  it("an export failure counts as failed and holds the cursor (not a silent skip)", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["/files?", () => response({ files: [file] })],
      ["/export", () => response({ error: { code: 403 } }, { status: 403 })],
    ]);
    const result = await collectDrive(sa, [{ id: "folder-1" }], {}, { fetchImpl: impl, log: () => {} });
    expect(result.items).toHaveLength(0);
    expect(result.skipped).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.cursor).toEqual({});
  });
});

describe("collectChat", () => {
  const space = { name: "spaces/AAAA" };
  // Real Chat message names are opaque resource ids; createTime is the
  // incremental key, and Message.text is a plain string.
  const msg = (name: string, createTime: string, text: string) => ({ name, text, argumentText: text, createTime });

  it("lists configured spaces only, ingests messages, sets the ISO cursor", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["/spaces?", () => response({ spaces: [space, { name: "spaces/OTHER" }] })],
      ["/messages?", () => response({ messages: [msg("spaces/AAAA/messages/AAA", "2024-01-01T00:00:00Z", "old"), msg("spaces/AAAA/messages/BBB", "2024-01-02T00:00:00Z", "new")] })],
    ]);
    const result = await collectChat(sa, [space], {}, { fetchImpl: impl, log: () => {} });
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({ ref: "spaces/AAAA/messages/AAA" });
    expect(result.items[0].text).toContain("old");
    expect(result.cursor).toEqual({ "spaces/AAAA": "2024-01-02T00:00:00Z" });
  });

  it("filters server-side at the ISO cursor (createTime > prev, asc order)", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["/spaces?", () => response({ spaces: [space] })],
      ["/messages?", (url) => {
        expect(url.searchParams.get("orderBy")).toBe("createTime asc");
        expect(url.searchParams.get("filter")).toBe('createTime > "2024-01-01T00:00:00Z"');
        return response({ messages: [msg("spaces/AAAA/messages/BBB", "2024-01-02T00:00:00Z", "new"), msg("spaces/AAAA/messages/CCC", "2024-01-03T00:00:00Z", "")] });
      }],
    ]);
    const result = await collectChat(
      sa,
      [space],
      { chat: { "spaces/AAAA": "2024-01-01T00:00:00Z" } } satisfies GoogleCursor,
      { fetchImpl: impl, log: () => {} },
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0].text).toContain("new");
  });

  it("a configured space that is not returned is logged and skipped", async () => {
    const logged: string[] = [];
    const { impl } = routingFetch([tokenRoute, ["/spaces?", () => response({ spaces: [] })]]);
    const result = await collectChat(sa, [{ name: "spaces/GONE" }], {}, { fetchImpl: impl, log: (l) => logged.push(l) });
    expect(result.items).toHaveLength(0);
    expect(logged.join("\n")).toContain("spaces/GONE");
  });
});

describe("googleAdapter", () => {
  const row = { id: "s1", adapter: "google", entity: "someone", config: {}, secret: "google-sa", enabled: true, cursor: {}, last_run_at: null, last_error: null } satisfies SourceRow;
  const keyJson = JSON.stringify({ client_email: "bot@corp.iam.gserviceaccount.com", private_key: sa.privateKey });

  it("requires a stored secret name", async () => {
    await expect(
      googleAdapter.collect({ ...row, secret: null }, { db: null as never, cfg: null as never, log: () => {} }),
    ).rejects.toThrow(SourceConfigError);
  });

  it("collects the union of configured scopes into one result", async () => {
    const { impl } = routingFetch([
      tokenRoute,
      ["/messages?", () => response({ messages: [] })],
      ["/files?", () => response({ files: [] })],
      ["/spaces?", () => response({ spaces: [] })],
    ]);
    const result = await googleAdapter.collect(
      { ...row, config: { mailboxes: [{ email: "a@b.c" }], folders: [{ id: "f" }], spaces: [{ name: "spaces/A" }] } },
      { db: null as never, cfg: null as never, log: () => {}, fetchImpl: impl },
      keyJson,
    );
    expect(result.items).toEqual([]);
    expect(result.cursor).toMatchObject({ gmail: { "a@b.c": expect.any(Number) } });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/google.test.ts`
Expected: FAIL — `collectGmail`/`collectDrive`/`collectChat`/`googleAdapter`/`ITEM_MAX_CHARS` not exported.

- [ ] **Step 3: Append collectors + adapter to `src/google.ts`**

Append to `src/google.ts` (add imports at the top: `import type { Adapter, AdapterDeps, CollectResult, SourceItem } from "./adapters";` and `import type { SourceRow } from "./sources";` — `SourceConfigError` is already imported):

```ts
const GMAIL_API = "https://gmail.googleapis.com/gmail/v1";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const CHAT_API = "https://chat.googleapis.com/v1";

/** Per-item ceiling before distillation (a pathological email/doc must not
 *  explode the chunk loop). captureTurns chunks internally below this. */
export const ITEM_MAX_CHARS = 100_000;
const PAGE_SIZE = 100;
/** Pages per list call per tick — the rest waits for the next tick (cursor
 *  re-listing is deduped by packet sha). */
const MAX_PAGES_PER_TICK = 5;

export interface GmailDrain {
  /** Exact query that issued `pageToken` (Gmail tokens are query-bound). */
  q: string;
  pageToken: string;
  /** Newest internalDate seen in this drain (provisional watermark). */
  newest: number;
  /** Oldest message successfully processed in this drain (0 = none yet). */
  oldest: number;
  /** Pre-drain cursor floor (or first-run null/now) the drain cannot pass. */
  since: number | null;
}

export interface GoogleCursor {
  gmail?: Record<string, number>;
  /** In-flight Gmail backlog drains: the exact query + continuation token a
   *  capped tick left off at, plus the watermarks needed to finish and to
   *  fall back safely if the token dies. Gmail lists newest-first, so a date
   *  watermark alone re-fetches the newest page forever and never reaches the
   *  deeper backlog. Replaced wholesale per tick. */
  gmailDrains?: Record<string, GmailDrain>;
  drive?: Record<string, string>;
  chat?: Record<string, string>; // space name → last createTime (ISO)
}

export interface CollectDeps {
  fetchImpl: typeof fetch;
  log: (line: string) => void;
}

async function googleJson(token: string, url: string, params: Record<string, string>, fetchImpl: typeof fetch): Promise<Record<string, unknown>> {
  const res = await fetchImpl(`${url}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new GoogleApiError(res.status, `GET ${url} failed: HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

async function googleText(token: string, url: string, params: Record<string, string>, fetchImpl: typeof fetch): Promise<string> {
  const res = await fetchImpl(`${url}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new GoogleApiError(res.status, `GET ${url} failed: HTTP ${res.status}`);
  return res.text();
}

/** Gmail search accepts epoch seconds in after:/before: at second granularity
 *  (unlike YYYY/MM/DD's UTC day buckets, which re-fetch the newest window on
 *  a day-granular after: and drop the sub-day remainder). */
function gmailQuery(query: string | undefined, since: number | null, before: number): string {
  return [query, since !== null ? `after:${since}` : null, before > 0 ? `before:${before}` : null].filter(Boolean).join(" ");
}

function headerValue(payload: { headers?: { name: string; value: string }[] } | undefined, name: string): string {
  const header = payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase());
  return header?.value ?? "";
}

function textPart(payload: { body?: { data?: string }; parts?: unknown } | undefined): string {
  // Single-part messages carry the body on payload.body, not payload.parts.
  if (payload?.body?.data) return Buffer.from(payload.body.data, "base64url").toString("utf8");
  const parts = (payload?.parts ?? []) as { mimeType?: string; body?: { data?: string }; parts?: unknown }[];
  for (const part of parts) {
    if (part.mimeType === "text/plain" && part.body?.data) {
      return Buffer.from(part.body.data, "base64url").toString("utf8");
    }
    const nested = textPart(part);
    if (nested) return nested;
  }
  return "";
}

export async function collectGmail(
  sa: ServiceAccount,
  mailboxes: GoogleMailbox[],
  cursor: GoogleCursor,
  deps: CollectDeps,
): Promise<{ items: SourceItem[]; cursor: Record<string, number>; drains: Record<string, GmailDrain>; failed: number; skipped: number }> {
  const items: SourceItem[] = [];
  const next: Record<string, number> = { ...(cursor.gmail ?? {}) };
  const drains: Record<string, GmailDrain> = { ...(cursor.gmailDrains ?? {}) };
  const now = Math.floor(Date.now() / 1000);
  let failed = 0;
  for (const mb of mailboxes) {
    const prev = typeof next[mb.email] === "number" ? next[mb.email] : null;
    const prior = drains[mb.email];
    // First run without a query: only mail arriving from now on (no
    // whole-mailbox firehose). First run with a query: run the query once.
    // A resumed drain carries the pre-drain floor established when it began.
    const since = prior ? prior.since : (prev ?? (mb.query ? null : now));
    // Domain-wide delegation: impersonate the named mailbox for its token.
    const token = await serviceAccountToken(sa, [GMAIL_SCOPE], deps.fetchImpl, mb.email);
    // newest survives across capped ticks in the drain so completion cannot
    // fall back to the provisional watermark it wrote at cap time.
    let newest = Math.max(prior?.newest ?? 0, prev ?? 0);
    let oldest = prior?.oldest ?? 0; // oldest successfully processed (0 = none yet)
    let mbFailed = 0;
    // Gmail lists newest-first, so a date watermark alone re-fetches the
    // newest page forever and never reaches a deeper backlog: a capped tick
    // stores the drain and the next tick resumes with the exact same request
    // (Gmail ties page tokens to the request that issued them).
    let drain: GmailDrain | undefined = prior;
    let q = drain?.q ?? gmailQuery(mb.query, since, 0);
    let pageToken: string | undefined = drain?.pageToken;
    let page = 0;
    let listFailed = false;
    for (; page < MAX_PAGES_PER_TICK; page++) {
      let res: Record<string, unknown>;
      try {
        res = await googleJson(
          token,
          `${GMAIL_API}/users/${encodeURIComponent(mb.email)}/messages`,
          { q, maxResults: String(PAGE_SIZE), ...(pageToken ? { pageToken } : {}) },
          deps.fetchImpl,
        );
      } catch (error) {
        if (drain && pageToken) {
          // Continuation token expired/rejected: re-list the exact unprocessed
          // window (older than everything already seen, no older than the
          // pre-drain floor) without the dead token.
          deps.log(`gmail: ${mb.email} continuation token rejected — falling back to unprocessed window`);
          drain = undefined;
          q = gmailQuery(mb.query, since, oldest);
          pageToken = undefined;
          page--; // retry without the token; do not consume page budget
          continue;
        }
        mbFailed++;
        listFailed = true;
        deps.log(`gmail: list failed for ${mb.email}: ${error instanceof Error ? error.message : String(error)}`);
        break;
      }
      const messages = (res.messages ?? []) as { id: string }[];
      for (const m of messages) {
        try {
          const msg = (await googleJson(
            token,
            `${GMAIL_API}/users/${encodeURIComponent(mb.email)}/messages/${m.id}`,
            { format: "full" },
            deps.fetchImpl,
          )) as { internalDate?: string; snippet?: string; payload?: { headers?: { name: string; value: string }[]; body?: { data?: string }; parts?: unknown } };
          const body = textPart(msg.payload) || msg.snippet || "";
          const text =
            `From: ${headerValue(msg.payload, "From")}\n` +
            `To: ${headerValue(msg.payload, "To")}\n` +
            `Subject: ${headerValue(msg.payload, "Subject")}\n` +
            `Date: ${headerValue(msg.payload, "Date")}\n\n${body}`.slice(0, ITEM_MAX_CHARS);
          items.push({ text, ref: `gmail:${mb.email}:${m.id}`, ...(mb.entity ? { entity: mb.entity } : {}) });
          const ts = msg.internalDate ? Math.floor(Number(msg.internalDate) / 1000) : 0;
          if (ts > newest) newest = ts;
          if (ts > 0 && (oldest === 0 || ts < oldest)) oldest = ts;
        } catch (error) {
          mbFailed++;
          deps.log(`gmail: skip message ${mb.email}/${m.id}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (typeof res.nextPageToken !== "string") {
        pageToken = undefined;
        break;
      }
      pageToken = res.nextPageToken;
    }
    const capped = page >= MAX_PAGES_PER_TICK;
    if (mbFailed > 0 || listFailed) {
      // Hold the cursor: failed messages/pages retry next tick (an in-flight
      // drain, if any, is kept so the backlog resume continues).
      failed += mbFailed;
    } else if (capped && pageToken) {
      drains[mb.email] = { q, pageToken, newest, oldest, since }; // resume exact request next tick
      // Provisional watermark is the NEWEST seen — never `oldest`: writing the
      // oldest ts re-anchors the next tick's day-granular after: on the newest
      // window, re-fetches the same page, and loops forever.
      next[mb.email] = newest;
    } else {
      delete drains[mb.email];
      const watermark = Math.max(prior?.newest ?? 0, newest, prev ?? 0);
      if (watermark > 0) {
        next[mb.email] = watermark;
      } else if (prev !== null) {
        next[mb.email] = prev;
      } else if (!mb.query) {
        next[mb.email] = now;
      }
    }
    // else: first run, query, nothing found — leave the cursor absent so the
    // query is retried next tick.
  }
  return { items, cursor: next, drains, failed, skipped: 0 };
}

export async function collectDrive(
  sa: ServiceAccount,
  folders: { id: string }[],
  cursor: GoogleCursor,
  deps: CollectDeps,
): Promise<{ items: SourceItem[]; cursor: Record<string, string>; failed: number; skipped: number }> {
  const items: SourceItem[] = [];
  const next: Record<string, string> = { ...(cursor.drive ?? {}) };
  const token = await serviceAccountToken(sa, [DRIVE_SCOPE], deps.fetchImpl);
  let skipped = 0;
  let failed = 0;
  for (const folder of folders) {
    const prev = typeof next[folder.id] === "string" ? next[folder.id] : null;
    const q =
      `'${folder.id}' in parents and trashed = false` + (prev ? ` and modifiedTime > '${prev}'` : "");
    let newest = prev ?? "";
    let folderFailed = 0;
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
      const res = await googleJson(
        token,
        `${DRIVE_API}/files`,
        {
          q,
          corpora: "allDrives",
          includeItemsFromAllDrives: "true",
          supportsAllDrives: "true",
          orderBy: "modifiedTime",
          pageSize: String(PAGE_SIZE),
          fields: "nextPageToken,files(id,name,mimeType,modifiedTime)",
          ...(pageToken ? { pageToken } : {}),
        },
        deps.fetchImpl,
      );
      const files = (res.files ?? []) as { id: string; name: string; mimeType: string; modifiedTime: string }[];
      for (const file of files) {
        try {
          // Docs count iff they live in a configured folder (spec §C2); export
          // as plain text. Other types are out of scope for v1.
          const content =
            file.mimeType === "application/vnd.google-apps.document"
              ? await googleText(token, `${DRIVE_API}/files/${file.id}/export`, { mimeType: "text/plain" }, deps.fetchImpl)
              : file.mimeType === "text/plain"
                ? await googleText(token, `${DRIVE_API}/files/${file.id}`, { alt: "media" }, deps.fetchImpl)
                : null;
          if (content === null) {
            // Intentionally out of scope: skip, but advance past it so a
            // folder of unsupported types does not wedge the cursor.
            skipped++;
            if (file.modifiedTime > newest) newest = file.modifiedTime;
            continue;
          }
          items.push({
            text: `Doc: ${file.name}\nModified: ${file.modifiedTime}\n\n${content}`.slice(0, ITEM_MAX_CHARS),
            ref: `drive:${file.id}`,
          });
          if (file.modifiedTime > newest) newest = file.modifiedTime;
        } catch (error) {
          folderFailed++;
          deps.log(`drive: skip file ${file.id}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (typeof res.nextPageToken !== "string") break;
      pageToken = res.nextPageToken;
    }
    // A failed export holds the folder cursor (retry next tick); an
    // intentional skip never does.
    if (folderFailed === 0 && newest) next[folder.id] = newest;
    failed += folderFailed;
  }
  return { items, cursor: next, failed, skipped };
}

export async function collectChat(
  sa: ServiceAccount,
  spaces: { name: string }[],
  cursor: GoogleCursor,
  deps: CollectDeps,
): Promise<{ items: SourceItem[]; cursor: Record<string, string>; failed: number; skipped: number }> {
  const items: SourceItem[] = [];
  const next: Record<string, string> = { ...(cursor.chat ?? {}) };
  const token = await serviceAccountToken(sa, CHAT_SCOPES, deps.fetchImpl);
  const res = await googleJson(token, `${CHAT_API}/spaces`, { pageSize: "200" }, deps.fetchImpl);
  const available = new Set(((res.spaces ?? []) as { name: string }[]).map((s) => s.name));
  let skipped = 0;
  for (const space of spaces) {
    if (!available.has(space.name)) {
      deps.log(`chat: space ${space.name} not visible to the service account — skipped`);
      skipped++;
      continue;
    }
    const prev = typeof next[space.name] === "string" ? next[space.name] : null;
    // Server-side incremental: createTime filter + ascending order, so the
    // cursor is an ISO timestamp and message names stay opaque.
    const params: Record<string, string> = {
      pageSize: String(PAGE_SIZE),
      orderBy: "createTime asc",
      fields: "nextPageToken,messages(name,text,argumentText,createTime)",
      ...(prev ? { filter: `createTime > "${prev}"` } : {}),
    };
    let newest = prev ?? "";
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
      const list = await googleJson(
        token,
        `${CHAT_API}/${space.name}/messages`,
        { ...params, ...(pageToken ? { pageToken } : {}) },
        deps.fetchImpl,
      );
      const messages = (list.messages ?? []) as { name: string; text?: string; argumentText?: string; createTime?: string }[];
      for (const message of messages) {
        const created = message.createTime ?? "";
        const text = message.text || message.argumentText || "";
        if (!created || !text.trim()) continue;
        items.push({ text: `Chat ${space.name}: ${text}`.slice(0, ITEM_MAX_CHARS), ref: message.name });
        if (created > newest) newest = created;
      }
      if (typeof list.nextPageToken !== "string") break;
      pageToken = list.nextPageToken;
    }
    if (newest) next[space.name] = newest;
  }
  return { items, cursor: next, failed: 0, skipped };
}

export const googleAdapter: Adapter = {
  type: "google",
  parseConfig(raw: unknown): Record<string, unknown> {
    const config = parseGoogleConfig(raw);
    return { mailboxes: config.mailboxes, folders: config.folders, spaces: config.spaces };
  },
  async collect(row: SourceRow, deps: AdapterDeps, secret?: string): Promise<CollectResult> {
    if (!secret) {
      throw new SourceConfigError(
        `google source ${row.id} has no secret name — store the service account key (npm run sources -- store-key) and set --secret`,
      );
    }
    const sa = parseServiceAccount(secret);
    const config = parseGoogleConfig(row.config);
    const cursor = (row.cursor ?? {}) as GoogleCursor;
    const collectDeps: CollectDeps = { fetchImpl: deps.fetchImpl ?? fetch, log: deps.log };
    const items: SourceItem[] = [];
    let skipped = 0;
    let failed = 0;
    const gmailCursor: Record<string, number> = {};
    const driveCursor: Record<string, string> = {};
    const chatCursor: Record<string, string> = {};
    if (config.mailboxes.length > 0) {
      const r = await collectGmail(sa, config.mailboxes, cursor, collectDeps);
      items.push(...r.items);
      skipped += r.skipped;
      failed += r.failed;
      Object.assign(gmailCursor, r.cursor);
    }
    if (config.folders.length > 0) {
      const r = await collectDrive(sa, config.folders, cursor, collectDeps);
      items.push(...r.items);
      skipped += r.skipped;
      failed += r.failed;
      Object.assign(driveCursor, r.cursor);
    }
    if (config.spaces.length > 0) {
      const r = await collectChat(sa, config.spaces, cursor, collectDeps);
      items.push(...r.items);
      skipped += r.skipped;
      failed += r.failed;
      Object.assign(chatCursor, r.cursor);
    }
    return {
      items,
      cursor: {
        ...(Object.keys(gmailCursor).length ? { gmail: { ...(cursor.gmail ?? {}), ...gmailCursor } } : {}),
        ...(Object.keys(driveCursor).length ? { drive: { ...(cursor.drive ?? {}), ...driveCursor } } : {}),
        ...(Object.keys(chatCursor).length ? { chat: { ...(cursor.chat ?? {}), ...chatCursor } } : {}),
      },
      skipped,
      failed,
    };
  },
  entityRefs(config: Record<string, unknown>): string[] {
    return parseGoogleConfig(config).mailboxes.map((m) => m.entity).filter((e): e is string => Boolean(e));
  },
};
```

Note on the test's `satisfies SourceRow` rows: `SourceRow` requires all nine fields; the test rows above carry them.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/google.test.ts`
Expected: PASS (all tests from Tasks 2–3; ~20 total).

- [ ] **Step 5: Typecheck and commit**

Run: `npm run typecheck`
Expected: clean.

```bash
git add src/google.ts tests/google.test.ts
git commit -m "feat(google): scoped Gmail/Drive/Chat collectors with cursors (C2)"
```

---

### Task 4: Adapter registry + sessions adapter

**Files:**
- Create: `src/adapters.ts`
- Test: `tests/adapters.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/adapters.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADAPTERS, sessionsAdapter, type AdapterDeps } from "../src/adapters";
import type { SourceRow } from "../src/sources";

const row = { id: "s1", adapter: "sessions", entity: "someone", config: {}, secret: null, enabled: true, cursor: {}, last_run_at: null, last_error: null } satisfies SourceRow;
const deps: AdapterDeps = { db: null as never, cfg: null as never, log: () => {} };

const piSession = [
  JSON.stringify({ type: "session", id: "sess-1", cwd: "/work", timestamp: "t" }),
  JSON.stringify({ type: "message", message: { role: "user", content: "how do we close books?" } }),
].join("\n");

function staging(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "kosha-staging-"));
  for (const [rel, body] of Object.entries(files)) {
    const path = join(dir, rel);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, body);
  }
  return dir;
}

describe("ADAPTERS registry", () => {
  it("registers the built-ins; adding an adapter is a code change, not config", () => {
    expect(Object.keys(ADAPTERS).sort()).toEqual(["google", "sessions"]);
    for (const adapter of Object.values(ADAPTERS)) expect(adapter.type).toBe(adapter.type);
  });
});

describe("sessionsAdapter", () => {
  it("parses staged session files by harness directory, plus legacy flat files", async () => {
    const dir = staging({
      "someone/pi/s1.jsonl": piSession,
      "someone/claude/s2.jsonl": JSON.stringify({ type: "user", message: { role: "user", content: "claude turn" } }),
      "someone/legacy.jsonl": piSession,
    });
    process.env.KOSHA_STAGING_DIR = dir;
    try {
      const result = await sessionsAdapter.collect(row, deps);
      expect(result.items).toHaveLength(3);
      expect(result.items.map((i) => i.ref).sort()).toEqual(["staging:legacy.jsonl", "staging:s1.jsonl", "staging:s2.jsonl"]);
      // Parity with backfill: the dedupe sha hashes the raw file content.
      expect(result.items.find((i) => i.ref === "staging:s1.jsonl")!.sha).toBe(createHash("sha256").update(piSession).digest("hex"));
      expect(result.items.some((i) => i.text.includes("how do we close books?"))).toBe(true);
      expect(result.cursor).toEqual({});
    } finally {
      delete process.env.KOSHA_STAGING_DIR;
    }
  });

  it("a missing staging dir yields no items, not an error", async () => {
    process.env.KOSHA_STAGING_DIR = join(mkdtempSync(join(tmpdir(), "kosha-empty-")), "nowhere");
    try {
      const result = await sessionsAdapter.collect(row, deps);
      expect(result.items).toEqual([]);
    } finally {
      delete process.env.KOSHA_STAGING_DIR;
    }
  });

  it("an unparseable file yields no items (silent skip, same as backfill)", async () => {
    const dir = staging({ "someone/pi/bad.jsonl": "{not json" });
    process.env.KOSHA_STAGING_DIR = dir;
    try {
      const result = await sessionsAdapter.collect(row, deps);
      expect(result.items).toHaveLength(0);
    } finally {
      delete process.env.KOSHA_STAGING_DIR;
    }
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/adapters.test.ts`
Expected: FAIL — cannot resolve `../src/adapters`.

- [ ] **Step 3: Create `src/adapters.ts`**

```ts
import { globSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { inferFormat } from "../scripts/backfill";
import type { KoshaConfig } from "./config";
import type { Db } from "./db";
import { parseClaudeText, parseOpencodeText, parseSessionText } from "./session";
import type { SourceRow } from "./sources";
import { googleAdapter } from "./google";

/** One ingestible unit from any adapter: raw material for captureTurns
 *  (chunked internally), a stable ref for provenance, optional entity
 *  override (per-mailbox mapping, spec §C2). */
export interface SourceItem {
  text: string;
  ref: string;
  entity?: string;
  /** Precomputed dedupe key (sha256 of the raw source bytes). When absent the
   *  worker hashes `text`; sessions sets it so its packets match backfill's
   *  raw-file sha keys exactly (Task 4 parity). */
  sha?: string;
}

export interface CollectResult {
  items: SourceItem[];
  /** Per-adapter incremental state, persisted after a clean pass. */
  cursor: Record<string, unknown>;
  skipped?: number;
  /** Items the adapter could not fetch/validate — the worker holds the
   *  cursor when > 0 (fail-closed, same rule as backfill). */
  failed?: number;
}

export interface AdapterDeps {
  db: Db;
  cfg: KoshaConfig;
  log: (line: string) => void;
  /** Tests inject a fake; production uses global fetch. */
  fetchImpl?: typeof fetch;
}

/** Declarative adapter contract (spec §C3): built-ins ship in code (PRs);
 *  source instances are config rows. No user-supplied code, ever. */
export interface Adapter {
  type: string;
  /** Validate + normalize raw config; throw SourceConfigError on bad shape. */
  parseConfig(raw: unknown): Record<string, unknown>;
  /** Entity names the config references beyond the source entity (per-mailbox
   *  overrides, spec §C2). The CLI/API validate these against the entities
   *  table at add/update time. */
  entityRefs?(config: Record<string, unknown>): string[];
  collect(row: SourceRow, deps: AdapterDeps, secret?: string): Promise<CollectResult>;
}

/** Sessions are push-based (connectors → upload-sessions → staging, nightly
 *  sweep). As a registry adapter it lets the worker drain the staging dir on
 *  a schedule too; packet sha dedupe makes overlap with nightly-sweep safe.
 *  The worker never deletes files — cleanup stays with backfill/nightly. */
export const sessionsAdapter: Adapter = {
  type: "sessions",
  parseConfig(): Record<string, unknown> {
    return {};
  },
  async collect(row: SourceRow, deps: AdapterDeps): Promise<CollectResult> {
    // `||` not `??`: compose sets KOSHA_STAGING_DIR to "" when unset.
    const root = process.env.KOSHA_STAGING_DIR || join(homedir(), "kosha-staging");
    const entityDir = join(root, row.entity);
    const files = [...globSync(join(entityDir, "{pi,claude,opencode}", "*.jsonl")), ...globSync(join(entityDir, "*.jsonl"))].sort();
    const items: SourceItem[] = [];
    for (const file of files) {
      try {
        const format = inferFormat(file, row.entity);
        const raw = readFileSync(file, "utf8");
        const fallback = basename(file, ".jsonl");
        const doc = format === "claude" ? parseClaudeText(raw, fallback) : format === "opencode" ? parseOpencodeText(raw, fallback) : parseSessionText(raw, fallback);
        if (!doc.text.trim()) continue;
        // sha over the raw bytes — the same dedupe key backfill.ts writes,
        // so worker and nightly-sweep packets never collide or double-write.
        items.push({ text: doc.text, ref: `staging:${basename(file)}`, sha: createHash("sha256").update(raw).digest("hex") });
      } catch (error) {
        deps.log(`sessions: skip ${file}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { items, cursor: row.cursor ?? {} };
  },
};

export const ADAPTERS: Record<string, Adapter> = { google: googleAdapter, sessions: sessionsAdapter };
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/adapters.test.ts tests/google.test.ts`
Expected: PASS.

- [ ] **Step 5: Typecheck, full suite, commit**

Run: `npm run typecheck && npm test`
Expected: clean / green.

```bash
git add src/adapters.ts tests/adapters.test.ts
git commit -m "feat(adapters): declarative adapter registry + sessions adapter (C3)"
```

---

### Task 5: Worker service

**Prerequisite:** Phase 5 (D0) merged or cherry-picked — this task imports `src/secrets.ts`.

**Files:**
- Create: `scripts/worker.ts`
- Modify: `package.json` (scripts), `docker-compose.yml` (worker service + `KOSHA_SECRETS_KEY` on app)
- Test: `tests/worker.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/worker.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { runSource, tick } from "../scripts/worker";
import { FakeDb } from "./fakes";
import type { KoshaConfig } from "../src/config";
import type { Adapter, AdapterDeps, CollectResult, SourceItem } from "../src/adapters";
import type { SourceRow } from "../src/sources";
import type { ValidateItem, ValidateResult, Validator } from "../src/validator";

const cfg: KoshaConfig = {
  dsn: "postgres://unused",
  endpoint: "http://llm/v1",
  llmModel: "judge",
  embeddingModel: "embed",
  embeddingDim: 3,
  self: "arjun",
  agentNames: [],
  allowedDomains: [],
  recallMinScore: 2,
  recallFusionWeights: [1, 1],
};

const row = { id: "s1", adapter: "fake", entity: "someone", config: {}, secret: null, enabled: true, cursor: {}, last_run_at: null, last_error: null } satisfies SourceRow;

const keepAll: Validator = async (items: ValidateItem[]) =>
  items.map((): ValidateResult => ({ keep: true, category: "fact", probability: 0.9 }));

function deps(items: SourceItem[], overrides: Partial<{ db: FakeDb; distillError: boolean }> = {}) {
  const db =
    overrides.db ??
    new FakeDb((sql) => {
      if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
      if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
      if (sql.includes("FROM backfilled_files")) return [];
      if (sql.includes("INSERT INTO backfilled_files")) return [{ id: "p1" }];
      if (sql.includes("INSERT INTO memories")) return [{ id: "m1" }];
      return [];
    });
  return {
    db,
    cfg,
    embed: async () => [0.1, 0.2, 0.3],
    judge: async () => ({ action: "insert" as const }),
    distill: overrides.distillError
      ? async () => {
          throw new Error("distill outage");
        }
      : async () => [{ category: "fact" as const, content: "a durable fact" }],
    validate: keepAll,
    log: () => {},
  };
}

const adapterFor = (result: CollectResult | (() => Promise<CollectResult>), type = "fake"): Adapter => ({
  type,
  parseConfig: () => ({}),
  collect: async (): Promise<CollectResult> => (typeof result === "function" ? await result() : result),
});

describe("runSource", () => {
  it("captures items through the gated path, records packets + edges, advances the cursor", async () => {
    const d = deps([{ text: "a durable fact", ref: "ref-1" }]);
    const summary = await runSource(d, row, { fake: adapterFor({ items: [{ text: "a durable fact", ref: "ref-1" }], cursor: { seen: 1 } }) });
    expect(summary).toMatchObject({ stored: 1, duplicates: 0, rejected: 0, unvalidated: 0, failed: 0 });
    const sqls = d.db.calls.map((c) => c.sql);
    expect(sqls.some((s) => s.includes("INSERT INTO backfilled_files"))).toBe(true);
    expect(sqls.some((s) => s.includes("INSERT INTO memory_edges"))).toBe(true);
    const cursorCall = d.db.calls.find((c) => c.sql.includes("UPDATE sources"))!;
    expect(cursorCall.sql).toContain("cursor = $1");
    expect(cursorCall.params).toContain(JSON.stringify({ seen: 1 }));
  });

  it("skips items whose packet sha is already processed (not failed)", async () => {
    let distilled = 0;
    const d = deps([], {
      db: new FakeDb((sql) => {
        if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
        if (sql.includes("FROM backfilled_files")) return [{ "?column?": 1 }];
        return [];
      }),
    });
    d.distill = async () => {
      distilled++;
      return [{ category: "fact" as const, content: "x" }];
    };
    const summary = await runSource(d, row, { fake: adapterFor({ items: [{ text: "seen before", ref: "ref-1" }], cursor: {} }) });
    expect(summary.skipped).toBe(1);
    expect(distilled).toBe(0);
    expect(d.db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
  });

  it("a failed item holds the cursor for retry and records last_error", async () => {
    const d = deps([], { distillError: true });
    const summary = await runSource(d, row, { fake: adapterFor({ items: [{ text: "boom item", ref: "ref-1" }], cursor: { seen: 1 } }) });
    expect(summary.failed).toBe(1);
    const runCall = d.db.calls.find((c) => c.sql.includes("UPDATE sources"))!;
    expect(runCall.sql).not.toContain("cursor =");
    expect(runCall.params).toContain(expect.stringContaining("retry"));
  });

  it("resolves a per-item entity override", async () => {
    const d = deps([]);
    await runSource(d, row, { fake: adapterFor({ items: [{ text: "t", ref: "r", entity: "someone-else" }], cursor: {} }) });
    const entityInsert = d.db.calls.find((c) => c.sql.includes("INSERT INTO entities"))!;
    expect(JSON.stringify(entityInsert.params)).toContain("someone-else");
  });

  it("an unresolvable per-item entity is a failed item that holds the cursor", async () => {
    const d = deps([], { db: new FakeDb(() => []) });
    const summary = await runSource(d, row, { fake: adapterFor({ items: [{ text: "t", ref: "r", entity: "ghost" }], cursor: {} }) });
    expect(summary.failed).toBe(1);
    expect(summary.skipped).toBe(0);
    const runCall = d.db.calls.find((c) => c.sql.includes("UPDATE sources"))!;
    expect(runCall.sql).not.toContain("cursor =");
  });

  it("a validator outage stores nothing, records a failed packet, and holds the cursor", async () => {
    const d = deps([], {
      db: new FakeDb((sql) => {
        if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
        if (sql.includes("INSERT INTO backfilled_files")) return [{ id: "p1" }];
        return [];
      }),
    });
    d.validate = async () => {
      throw new Error("validator down");
    };
    const summary = await runSource(d, row, { fake: adapterFor({ items: [{ text: "t", ref: "r" }], cursor: { seen: 1 } }) });
    expect(summary).toMatchObject({ stored: 0, failed: 1, unvalidated: 1 });
    expect(d.db.calls.some((c) => c.sql.includes("INSERT INTO memories"))).toBe(false);
    expect(d.db.calls.some((c) => c.sql.includes("INSERT INTO memory_edges"))).toBe(false);
    const packet = d.db.calls.find((c) => c.sql.includes("INSERT INTO backfilled_files"))!;
    expect(packet.params).toContain(true);
    const runCall = d.db.calls.find((c) => c.sql.includes("UPDATE sources"))!;
    expect(runCall.sql).not.toContain("cursor =");
  });

  it("uses the adapter-supplied sha when present (sessions dedupe parity with backfill)", async () => {
    const sha = "a".repeat(64);
    const d = deps([], {
      db: new FakeDb((sql) => {
        if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
        if (sql.includes("FROM backfilled_files")) return [{ "?column?": 1 }];
        return [];
      }),
    });
    const summary = await runSource(d, row, { fake: adapterFor({ items: [{ text: "x", ref: "staging:s1.jsonl", sha }], cursor: {} }) });
    expect(summary.skipped).toBe(1);
    expect(d.db.calls.find((c) => c.sql.includes("FROM backfilled_files"))!.params).toContain(sha);
  });

  it("tick isolates source failures: one bad collect does not stop the others", async () => {
    const good = adapterFor({ items: [], cursor: {} });
    const d = deps([], {
      db: new FakeDb((sql) => {
        if (sql.includes("FROM sources")) {
          return [
            { ...row, id: "bad", adapter: "bad" },
            { ...row, id: "good" },
          ];
        }
        if (sql.includes("SELECT id FROM entities")) return [{ id: "e1" }];
        return [];
      }),
    });
    await tick(d, { fake: good, bad: { type: "bad", parseConfig: () => ({}), collect: async () => { throw new Error("api down"); } } });
    const updates = d.db.calls.filter((c) => c.sql.includes("UPDATE sources"));
    expect(updates.some((c) => JSON.stringify(c.params).includes("api down"))).toBe(true);
  });

  it("tick survives a transient listSources failure (logs, does not crash)", async () => {
    const d = deps([]);
    const boom = new FakeDb(() => {
      throw new Error("connection blip");
    });
    await expect(tick({ ...d, db: boom }, {})).resolves.toBeUndefined();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/worker.test.ts`
Expected: FAIL — cannot resolve `../scripts/worker`.

- [ ] **Step 3: Create `scripts/worker.ts`**

```ts
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { ADAPTERS, type Adapter } from "../src/adapters";
import { captureTurns } from "../src/capture";
import { loadConfig, type KoshaConfig } from "../src/config";
import { createDb, type Db } from "../src/db";
import { createDecisionDeps } from "../src/decision-deps";
import { createEmbedder, type Embedder } from "../src/embed";
import { linkStored } from "../src/edges";
import { createDistiller, createJudge, type Distiller, type Judge } from "../src/llm";
import { remember } from "../src/remember";
import { listSources, setSourceRunState, type SourceRow } from "../src/sources";
import { getSecret, loadSecretsKey } from "../src/secrets";
import type { Validator } from "../src/validator";

export interface WorkerDeps {
  db: Db;
  cfg: KoshaConfig;
  embed: Embedder;
  judge: Judge;
  distill: Distiller;
  validate?: Validator;
  /** Loaded lazily — only sources with a secret name need it. */
  secretsKey?: Buffer;
  log: (line: string) => void;
  fetchImpl?: typeof fetch;
}

export interface SourceRunSummary {
  stored: number;
  duplicates: number;
  rejected: number;
  unvalidated: number;
  skipped: number;
  failed: number;
}

const DEFAULT_INTERVAL_MS = 300_000;

async function resolveEntity(deps: WorkerDeps, cache: Map<string, string | null>, name: string): Promise<string | null> {
  if (!cache.has(name)) {
    const rows = await deps.db.query<{ id: string }>("SELECT id FROM entities WHERE name = $1", [name]);
    cache.set(name, rows[0]?.id ?? null);
  }
  return cache.get(name) ?? null;
}

/** One source pass: collect → per-item packet dedupe → captureTurns →
 *  edges → cursor. Mirrors scripts/backfill.ts packet semantics exactly. */
export async function runSource(deps: WorkerDeps, row: SourceRow, adapters: Record<string, Adapter> = ADAPTERS): Promise<SourceRunSummary> {
  const adapter = adapters[row.adapter];
  if (!adapter) throw new Error(`unknown adapter "${row.adapter}"`);
  const secret = row.secret ? await getSecret(deps.db, (deps.secretsKey ??= loadSecretsKey()), row.secret) : undefined;
  const result = await adapter.collect(row, { db: deps.db, cfg: deps.cfg, log: deps.log, fetchImpl: deps.fetchImpl }, secret);
  const summary: SourceRunSummary = { stored: 0, duplicates: 0, rejected: 0, unvalidated: 0, skipped: result.skipped ?? 0, failed: result.failed ?? 0 };
  const entityCache = new Map<string, string | null>();
  const writePacket = async (
    entityId: string,
    sha: string,
    ref: string,
    inserted: number,
    superseded: number,
    duplicates: number,
    rejected: number,
    failed: boolean,
  ): Promise<string | null> => {
    const rows = await deps.db.query<{ id: string }>(
      `INSERT INTO backfilled_files (entity_id, sha256, path, session_id, inserted, superseded, duplicate, rejected, failed)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (entity_id, sha256) DO UPDATE SET
         path = EXCLUDED.path, session_id = EXCLUDED.session_id,
         inserted = EXCLUDED.inserted, superseded = EXCLUDED.superseded,
         duplicate = EXCLUDED.duplicate, rejected = EXCLUDED.rejected,
         failed = EXCLUDED.failed, processed_at = now()
       RETURNING id`,
      [entityId, sha, ref, ref, inserted, superseded, duplicates, rejected, failed],
    );
    return rows[0]?.id ?? null;
  };
  for (const item of result.items) {
    const entity = item.entity ?? row.entity;
    try {
      const entityId = await resolveEntity(deps, entityCache, entity);
      if (!entityId) {
        // Fail-closed: an unresolvable entity is a failed item, not a skip —
        // the cursor must hold so the item retries once the entity exists.
        deps.log(`worker: entity "${entity}" not found — holding cursor for ${item.ref}`);
        summary.failed++;
        continue;
      }
      const sha = item.sha ?? createHash("sha256").update(item.text).digest("hex");
      const seen = await deps.db.query(
        "SELECT 1 FROM backfilled_files WHERE entity_id = $1 AND sha256 = $2 AND NOT failed",
        [entityId, sha],
      );
      if (seen.length > 0) {
        summary.skipped++;
        continue;
      }
      const outcome = await captureTurns(
        {
          distill: deps.distill,
          validate: deps.validate,
          log: deps.log,
          remember: (category, content) =>
            remember(
              {
                db: deps.db,
                cfg: deps.cfg,
                embed: deps.embed,
                judge: deps.judge,
                // captureTurns only calls remember after the validator kept
                // the candidate, so the stamp is always "run". `by` is the
                // connector, per the provenance audit rule.
                provenance: {
                  session_id: item.ref,
                  machine: "kosha-worker",
                  cwd: "",
                  model: null,
                  by: `connector/${row.adapter}`,
                  validation: "run",
                },
              },
              { category, content, entity },
            ),
        },
        { text: item.text },
      );
      let inserted = 0;
      let superseded = 0;
      let duplicates = 0;
      let rejected = 0;
      for (const r of outcome.stored) {
        if (r.action === "inserted") inserted++;
        else if (r.action === "superseded") superseded++;
        else if (r.action === "duplicate") duplicates++;
        else rejected++;
      }
      summary.stored += inserted + superseded;
      summary.duplicates += duplicates;
      summary.rejected += rejected;
      // Validator outage (spec §B1 fail-closed): nothing stored, the packet
      // is recorded failed=true (evidence + retryable via the NOT-failed skip
      // filter), no edges are linked, and the cursor is held.
      if (outcome.unvalidated > 0) {
        summary.failed++;
        summary.unvalidated += outcome.unvalidated;
        deps.log(`worker: item ${item.ref} unvalidated (${outcome.unvalidated}) — validator outage, kept for retry`);
        await writePacket(entityId, sha, item.ref, inserted, superseded, duplicates, rejected, true);
        continue;
      }
      summary.unvalidated += outcome.unvalidated;
      const packet = await writePacket(entityId, sha, item.ref, inserted, superseded, duplicates, rejected, false);
      // Best-effort linkage (spec §B1): a lost edge never fails the run.
      try {
        await linkStored(
          deps.db,
          packet,
          outcome.stored.flatMap((r) => ("id" in r ? [r.id] : [])),
        );
      } catch {
        // B2 can re-derive edges from memories + provenance.
      }
    } catch (error) {
      // No packet was written, so the sha dedupe retries this item next tick.
      summary.failed++;
      deps.log(`worker: item ${item.ref} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // Cursor advances only on a clean pass — a held cursor re-lists (deduped)
  // until the failing item succeeds.
  await setSourceRunState(deps.db, row.id, {
    ...(summary.failed === 0 ? { cursor: result.cursor } : {}),
    error: summary.failed > 0 ? `${summary.failed} item(s) failed; cursor held for retry` : null,
  });
  return summary;
}

export async function tick(deps: WorkerDeps, adapters: Record<string, Adapter> = ADAPTERS): Promise<void> {
  let rows: SourceRow[];
  try {
    rows = await listSources(deps.db, true);
  } catch (error) {
    // Transient DB blip: log and skip the tick rather than crash the process.
    deps.log(`worker: listSources failed: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  for (const row of rows) {
    try {
      const summary = await runSource(deps, row, adapters);
      deps.log(
        `worker: ${row.adapter}/${row.entity} — stored=${summary.stored} dup=${summary.duplicates} rejected=${summary.rejected} unvalidated=${summary.unvalidated} skipped=${summary.skipped}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.log(`worker: ${row.adapter}/${row.entity} failed: ${message}`);
      try {
        await setSourceRunState(deps.db, row.id, { error: message });
      } catch {
        // DB down — nothing else to do; the next tick retries.
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  const decision = createDecisionDeps(cfg);
  const raw = process.env.KOSHA_WORKER_INTERVAL_MS;
  const intervalMs = raw === undefined ? DEFAULT_INTERVAL_MS : Number(raw);
  if (!Number.isFinite(intervalMs) || intervalMs < 5_000) {
    console.error(`kosha worker: KOSHA_WORKER_INTERVAL_MS must be a number >= 5000, got ${JSON.stringify(raw)}`);
    process.exit(1);
  }
  const deps: WorkerDeps = {
    db,
    cfg,
    embed: createEmbedder(cfg),
    judge: decision.judge ?? createJudge(cfg),
    distill: createDistiller(cfg),
    validate: decision.validate,
    log: (line) => console.log(line),
  };
  let running = false;
  const runTick = (): void => {
    if (running) return; // never overlap ticks
    running = true;
    tick(deps)
      .catch((error: unknown) => deps.log(`worker: tick failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        running = false;
      });
  };
  runTick();
  const timer = setInterval(runTick, intervalMs);
  const stop = async (): Promise<void> => {
    clearInterval(timer);
    await db.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/worker.test.ts`
Expected: PASS (9 tests).

- [ ] **Step 5: Register the scripts and the compose service**

In `package.json` scripts, add after `"bench"`:

```json
    "worker": "tsx scripts/worker.ts",
    "sources": "tsx scripts/sources.ts"
```

In `docker-compose.yml`: add `KOSHA_SECRETS_KEY: ${KOSHA_SECRETS_KEY:-}`, `KOSHA_DECISION_ENDPOINT: ${KOSHA_DECISION_ENDPOINT:-}` and `KOSHA_DECISION_TIMEOUT_MS: ${KOSHA_DECISION_TIMEOUT_MS:-}` to the `app` service's `environment` (if Phase 5 already added some, leave those), and add the worker service after `app`:

```yaml
  worker:
    build: .
    restart: unless-stopped # a transient DB blip must not kill the loop for good
    depends_on:
      db:
        condition: service_healthy
    environment:
      KOSHA_DSN: postgres://brain:${KOSHA_DB_PASSWORD:-brain}@db:5432/brain
      KOSHA_ENDPOINT: ${KOSHA_ENDPOINT:-}
      KOSHA_LLM_MODEL: ${KOSHA_LLM_MODEL:-}
      KOSHA_EMBEDDING_MODEL: ${KOSHA_EMBEDDING_MODEL:-}
      KOSHA_EMBEDDING_DIM: ${KOSHA_EMBEDDING_DIM:-768}
      KOSHA_SECRETS_KEY: ${KOSHA_SECRETS_KEY:-}
      KOSHA_DECISION_ENDPOINT: ${KOSHA_DECISION_ENDPOINT:-}
      KOSHA_DECISION_TIMEOUT_MS: ${KOSHA_DECISION_TIMEOUT_MS:-}
      KOSHA_WORKER_INTERVAL_MS: ${KOSHA_WORKER_INTERVAL_MS:-300000}
      # Empty when unset — sessionsAdapter falls back to the default dir, and
      # compose workers should not configure `sessions` sources without also
      # mounting that directory into the container.
      KOSHA_STAGING_DIR: ${KOSHA_STAGING_DIR:-}
    command: ["sh", "-c", "npm run worker"]
```

The worker has no port and no `/data` volume: it never migrates (app-only rule, spec §D1) and never serves HTTP.

- [ ] **Step 6: Typecheck, full suite, commit**

Run: `npm run typecheck && npm test`
Expected: clean / green.

```bash
git add scripts/worker.ts tests/worker.test.ts package.json docker-compose.yml
git commit -m "feat(worker): server-side source worker with packet dedupe + cursors (C2)"
```

---

### Task 6: Sources CLI

**Files:**
- Create: `scripts/sources.ts`
- Test: `tests/sources-cli.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/sources-cli.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "../scripts/sources";
import { FakeDb } from "./fakes";
import type { KoshaConfig } from "../src/config";
import type { SourceRow } from "../src/sources";

const cfg: KoshaConfig = {
  dsn: "postgres://unused",
  endpoint: "http://llm/v1",
  llmModel: "judge",
  embeddingModel: "embed",
  embeddingDim: 3,
  self: "arjun",
  agentNames: [],
  allowedDomains: [],
  recallMinScore: 2,
  recallFusionWeights: [1, 1],
};

const row = { id: "aaaa1111-0000-0000-0000-000000000000", adapter: "google", entity: "someone", config: {}, secret: null, enabled: false, cursor: {}, last_run_at: null, last_error: null } satisfies SourceRow;

function cliDb(handler: (sql: string, params?: unknown[]) => unknown[] = () => []): FakeDb {
  return new FakeDb((sql, params) => {
    if (sql.includes("FROM entities")) return [{ id: "e1" }];
    return handler(sql, params);
  });
}

describe("sources CLI", () => {
  it("add validates adapter, entity, config and stores the key when asked", async () => {
    process.env.KOSHA_SECRETS_KEY = "ab".repeat(32);
    const dir = mkdtempSync(join(tmpdir(), "kosha-cli-"));
    const keyPath = join(dir, "sa.json");
    writeFileSync(keyPath, JSON.stringify({ client_email: "bot@corp.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----" }));
    const logged: string[] = [];
    const db = cliDb((sql) => {
      if (sql.includes("INSERT INTO sources")) return [row];
      if (sql.includes("INSERT INTO secrets")) return [];
      return [];
    });
    const code = await runCli(
      ["add", "--adapter", "google", "--entity", "Someone", "--key-file", keyPath, "--config", '{"mailboxes":[{"email":"a@b.c"}]}'],
      { db, cfg, log: (l) => logged.push(l) },
    );
    expect(code).toBe(0);
    const sourceInsert = db.calls.find((c) => c.sql.includes("INSERT INTO sources"))!;
    expect(sourceInsert.params).toContain("google");
    expect(sourceInsert.params).toContain("someone");
    const secretInsert = db.calls.find((c) => c.sql.includes("INSERT INTO secrets"))!;
    expect(JSON.stringify(secretInsert.params)).not.toContain("BEGIN PRIVATE KEY");
    expect(logged.join("\n")).toContain(row.id);
    delete process.env.KOSHA_SECRETS_KEY;
  });

  it("rejects an unknown adapter and a missing entity loudly", async () => {
    const logged: string[] = [];
    const code = await runCli(["add", "--adapter", "nope", "--entity", "someone"], { db: cliDb(), cfg, log: (l) => logged.push(l) });
    expect(code).toBe(1);
    expect(logged.join("\n")).toContain("unknown adapter");
    const db2 = new FakeDb(() => []); // entities lookup returns nothing
    const code2 = await runCli(["add", "--adapter", "google", "--entity", "ghost"], { db: db2, cfg, log: (l) => logged.push(l) });
    expect(code2).toBe(1);
    expect(logged.join("\n")).toContain("does not exist");
  });

  it("add validates per-mailbox entity overrides against the entities table", async () => {
    const logged: string[] = [];
    const db = new FakeDb((sql, params) => {
      if (sql.includes("FROM entities")) return params?.[0] === "someone" ? [{ id: "e1" }] : [];
      if (sql.includes("INSERT INTO sources")) return [row];
      return [];
    });
    const code = await runCli(
      ["add", "--adapter", "google", "--entity", "someone", "--config", '{"mailboxes":[{"email":"a@b.c","entity":"ghost"}]}'],
      { db, cfg, log: (l) => logged.push(l) },
    );
    expect(code).toBe(1);
    expect(logged.join("\n")).toContain('entity "ghost" does not exist');
    expect(db.calls.some((c) => c.sql.includes("INSERT INTO sources"))).toBe(false);
  });

  it("enable/disable resolve an id prefix uniquely", async () => {
    const logged: string[] = [];
    const db = new FakeDb((sql) => (sql.includes("LIKE") ? [row] : [row]));
    expect(await runCli(["enable", "aaaa"], { db, cfg, log: (l) => logged.push(l) })).toBe(0);
    const update = db.calls.find((c) => c.sql.includes("UPDATE sources"))!;
    expect(update.params).toContain(true);
    const ambiguous = new FakeDb((sql) => (sql.includes("LIKE") ? [row, { ...row, id: "aaaa2222-0000-0000-0000-000000000000" }] : []));
    expect(await runCli(["disable", "aaaa"], { db: ambiguous, cfg, log: (l) => logged.push(l) })).toBe(1);
    expect(logged.join("\n")).toContain("ambiguous");
  });

  it("store-key encrypts into D0 and refuses without the master key", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kosha-cli-"));
    const keyPath = join(dir, "sa.json");
    writeFileSync(keyPath, JSON.stringify({ client_email: "bot@corp.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----" }));
    const db = new FakeDb((sql) => (sql.includes("INSERT INTO secrets") ? [] : []));
    process.env.KOSHA_SECRETS_KEY = "ab".repeat(32);
    expect(await runCli(["store-key", "--name", "google-sa", "--file", keyPath], { db, cfg, log: () => {} })).toBe(0);
    delete process.env.KOSHA_SECRETS_KEY;
    expect(await runCli(["store-key", "--name", "google-sa", "--file", keyPath], { db, cfg, log: () => {} })).toBe(1);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/sources-cli.test.ts`
Expected: FAIL — cannot resolve `../scripts/sources`.

- [ ] **Step 3: Create `scripts/sources.ts`**

```ts
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { ADAPTERS } from "../src/adapters";
import { loadConfig } from "../src/config";
import { createDb } from "../src/db";
import { normalizeName } from "../src/entities";
import { parseServiceAccount } from "../src/google";
import { setSecret, loadSecretsKey } from "../src/secrets";
import { entityExists, findSourceByPrefix, insertSource, listSources, updateSource } from "../src/sources";

export interface CliDeps {
  db: import("../src/db").Db;
  cfg: import("../src/config").KoshaConfig;
  log: (line: string) => void;
}

interface ParsedArgs {
  positional: string[];
  opts: Record<string, string>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const opts: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (key === "enabled") {
      opts.enabled = "true";
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`--${key} needs a value`);
    opts[key] = value;
    i++;
  }
  return { positional, opts };
}

async function cmdList(deps: CliDeps): Promise<void> {
  const rows = await listSources(deps.db);
  if (rows.length === 0) {
    deps.log("no sources configured");
    return;
  }
  for (const row of rows) {
    deps.log(
      `${row.id}  ${row.adapter}/${row.entity}  enabled=${row.enabled}  secret=${row.secret ?? "-"}  last_error=${row.last_error ?? "-"}`,
    );
  }
}

async function cmdAdd(opts: Record<string, string>, deps: CliDeps): Promise<void> {
  const adapterKey = opts.adapter;
  if (!adapterKey) throw new Error("--adapter is required");
  const adapter = ADAPTERS[adapterKey];
  if (!adapter) throw new Error(`unknown adapter "${adapterKey}" (known: ${Object.keys(ADAPTERS).join(", ")})`);
  const entityRaw = opts.entity;
  if (!entityRaw) throw new Error("--entity is required");
  const entity = normalizeName(entityRaw);
  if (!(await entityExists(deps.db, entity))) {
    throw new Error(`entity "${entity}" does not exist — add the person first (npm run add-user -w web -- ...)`);
  }
  let rawConfig: unknown = {};
  if (opts.config !== undefined) {
    try {
      rawConfig = JSON.parse(opts.config);
    } catch {
      throw new Error("--config must be valid JSON");
    }
  }
  const config = adapter.parseConfig(rawConfig); // SourceConfigError propagates
  // Per-item entity overrides (spec §C2) must exist, same rule as the source
  // entity — a typo'd mailbox entity would otherwise silently drop items.
  for (const ref of adapter.entityRefs?.(config) ?? []) {
    if (!(await entityExists(deps.db, ref))) {
      throw new Error(`entity "${ref}" (mailbox override) does not exist — add the person first`);
    }
  }
  let secret = opts.secret;
  if (opts["key-file"] !== undefined) {
    const name = secret ?? `sources/${adapterKey}/${entity}`;
    const json = readFileSync(opts["key-file"], "utf8");
    if (adapterKey === "google") parseServiceAccount(json); // validate before storing
    await setSecret(deps.db, loadSecretsKey(), name, json);
    secret = name;
    deps.log(`stored secret "${name}"`);
  }
  const row = await insertSource(deps.db, {
    adapter: adapterKey,
    entity,
    config,
    ...(secret ? { secret } : {}),
    enabled: opts.enabled === "true",
  });
  deps.log(`added source ${row.id} (${adapterKey}/${entity})`);
}

async function cmdToggle(command: "enable" | "disable", positional: string[], deps: CliDeps): Promise<void> {
  const [idOrPrefix] = positional;
  if (!idOrPrefix) throw new Error(`usage: sources ${command} <id>`);
  const matches = await findSourceByPrefix(deps.db, idOrPrefix);
  if (matches.length === 0) throw new Error(`no source matches "${idOrPrefix}"`);
  if (matches.length > 1) throw new Error(`"${idOrPrefix}" is ambiguous (${matches.length} matches)`);
  await updateSource(deps.db, matches[0].id, { enabled: command === "enable" });
  deps.log(`${matches[0].id} ${command === "enable" ? "enabled" : "disabled"}`);
}

async function cmdStoreKey(opts: Record<string, string>, deps: CliDeps): Promise<void> {
  const name = opts.name;
  const file = opts.file;
  if (!name || !file) throw new Error("usage: sources store-key --name <name> --file <path>");
  const json = readFileSync(file, "utf8");
  await setSecret(deps.db, loadSecretsKey(), name, json);
  deps.log(`stored secret "${name}"`);
}

export async function runCli(argv: string[], deps: CliDeps): Promise<number> {
  const { positional, opts } = parseArgs(argv);
  const command = positional[0];
  try {
    switch (command) {
      case "list":
        await cmdList(deps);
        break;
      case "add":
        await cmdAdd(opts, deps);
        break;
      case "enable":
      case "disable":
        await cmdToggle(command, positional.slice(1), deps);
        break;
      case "store-key":
        await cmdStoreKey(opts, deps);
        break;
      default:
        throw new Error(`unknown command "${command ?? ""}" (expected list | add | enable | disable | store-key)`);
    }
    return 0;
  } catch (error) {
    deps.log(`sources: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig(process.cwd());
  const db = createDb(cfg.dsn);
  try {
    process.exitCode = await runCli(process.argv.slice(2), { db, cfg, log: (line) => console.log(line) });
  } finally {
    await db.close();
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/sources-cli.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Typecheck, full suite, commit**

Run: `npm run typecheck && npm test`
Expected: clean / green.

```bash
git add scripts/sources.ts tests/sources-cli.test.ts
git commit -m "feat(sources): config CLI (list/add/enable/disable/store-key) (C2/C3)"
```

---

### Task 7: Config API (signed-in REST)

**Files:**
- Create: `web/src/lib/sources.ts`
- Modify: `web/src/app/api/sources/route.ts`, `web/src/app/api/sources/[id]/route.ts` (create)
- Test: `web/src/lib/sources.test.ts`

The UI (Phase 7 / D1) wraps this API; it exists now per spec §C2 ("a config API/CLI writing scopes to D0's encrypted store").

- [ ] **Step 1: Write the failing tests**

Create `web/src/lib/sources.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { parseSourceInput, parseSourcePatch } from "./sources";
import { BadInput } from "./validate";

describe("parseSourceInput", () => {
  it("accepts a minimal create and normalizes the entity", () => {
    expect(parseSourceInput({ adapter: "google", entity: " Someone " })).toEqual({
      adapter: "google",
      entity: "someone",
      config: {},
    });
  });

  it("carries optional config, secret, enabled", () => {
    expect(
      parseSourceInput({ adapter: "google", entity: "someone", config: { mailboxes: [] }, secret: "google-sa", enabled: true }),
    ).toEqual({ adapter: "google", entity: "someone", config: { mailboxes: [] }, secret: "google-sa", enabled: true });
  });

  it("rejects malformed bodies", () => {
    expect(() => parseSourceInput(null)).toThrow(BadInput);
    expect(() => parseSourceInput({ entity: "someone" })).toThrow(/adapter/);
    expect(() => parseSourceInput({ adapter: "google" })).toThrow(/entity/);
    expect(() => parseSourceInput({ adapter: "google", entity: "someone", config: [] })).toThrow(/config/);
    expect(() => parseSourceInput({ adapter: "google", entity: "someone", secret: "" })).toThrow(/secret/);
    expect(() => parseSourceInput({ adapter: "google", entity: "someone", enabled: "yes" })).toThrow(/enabled/);
  });
});

describe("parseSourcePatch", () => {
  it("accepts partial updates", () => {
    expect(parseSourcePatch({ enabled: false })).toEqual({ enabled: false });
    expect(parseSourcePatch({ config: {} })).toEqual({ config: {} });
    expect(parseSourcePatch({ secret: null })).toEqual({ secret: null });
  });

  it("requires at least one field and rejects malformed ones", () => {
    expect(() => parseSourcePatch({})).toThrow(BadInput);
    expect(() => parseSourcePatch({ enabled: 1 })).toThrow(/enabled/);
    expect(() => parseSourcePatch({ config: "x" })).toThrow(/config/);
    expect(() => parseSourcePatch({ secret: "" })).toThrow(/secret/);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -w web` (or `npx vitest run --dir web src/lib/sources.test.ts` from `web/`)
Expected: FAIL — cannot resolve `./sources`.

- [ ] **Step 3: Create `web/src/lib/sources.ts`**

```ts
import { normalizeName } from "@kosha/entities";
import { BadInput } from "./validate";

export interface SourceInput {
  adapter: string;
  entity: string;
  config: Record<string, unknown>;
  secret?: string;
  enabled?: boolean;
}

function objectField(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new BadInput(`${field} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

export function parseSourceInput(input: unknown): SourceInput {
  const body = objectField(input, "body");
  const adapter = body.adapter;
  if (typeof adapter !== "string" || !adapter.trim()) throw new BadInput("adapter is required");
  const entityRaw = body.entity;
  if (typeof entityRaw !== "string" || !entityRaw.trim()) throw new BadInput("entity is required");
  const config = body.config === undefined ? {} : objectField(body.config, "config");
  let secret: string | undefined;
  if (body.secret !== undefined) {
    if (typeof body.secret !== "string" || !body.secret.trim() || body.secret.length > 200) {
      throw new BadInput("secret must be a non-empty string (at most 200 chars)");
    }
    secret = body.secret.trim();
  }
  if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
    throw new BadInput("enabled must be a boolean");
  }
  return {
    adapter: adapter.trim(),
    entity: normalizeName(entityRaw),
    config,
    ...(secret ? { secret } : {}),
    ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
  };
}

export function parseSourcePatch(input: unknown): {
  config?: Record<string, unknown>;
  secret?: string | null;
  enabled?: boolean;
} {
  const body = objectField(input, "body");
  const patch: { config?: Record<string, unknown>; secret?: string | null; enabled?: boolean } = {};
  if (body.config !== undefined) patch.config = objectField(body.config, "config");
  if (body.secret !== undefined) {
    if (body.secret !== null && (typeof body.secret !== "string" || !body.secret.trim() || body.secret.length > 200)) {
      throw new BadInput("secret must be null or a non-empty string (at most 200 chars)");
    }
    patch.secret = body.secret === null ? null : (body.secret as string).trim();
  }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") throw new BadInput("enabled must be a boolean");
    patch.enabled = body.enabled;
  }
  if (Object.keys(patch).length === 0) throw new BadInput("nothing to update (config, secret, enabled)");
  return patch;
}
```

- [ ] **Step 4: Create the routes**

Create `web/src/app/api/sources/route.ts`:

```ts
import { headers } from "next/headers";
import { ADAPTERS } from "@kosha/adapters";
import { errorResponse, json } from "@/lib/http";
import { getUser } from "@/lib/session";
import { koshaDeps } from "@/lib/kosha";
import { getSecret, loadSecretsKey } from "@kosha/secrets";
import { entityExists, insertSource, listSources, SourceConfigError } from "@kosha/sources";
import { parseSourceInput } from "@/lib/sources";

export async function GET() {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const { db } = koshaDeps();
    return json({ sources: await listSources(db) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const input = parseSourceInput(await request.json());
    const adapter = ADAPTERS[input.adapter];
    if (!adapter) return json({ error: `unknown adapter "${input.adapter}" (known: ${Object.keys(ADAPTERS).join(", ")})` }, 400);
    let config: Record<string, unknown>;
    try {
      config = adapter.parseConfig(input.config);
    } catch (error) {
      if (error instanceof SourceConfigError) return json({ error: error.message }, 400);
      throw error;
    }
    const { db } = koshaDeps();
    if (!(await entityExists(db, input.entity))) {
      return json({ error: `entity "${input.entity}" does not exist — add the person first (/users)` }, 400);
    }
    // Per-item entity overrides (spec §C2) must exist, same rule as above.
    for (const ref of adapter.entityRefs?.(config) ?? []) {
      if (!(await entityExists(db, ref))) {
        return json({ error: `entity "${ref}" (mailbox override) does not exist — add the person first (/users)` }, 400);
      }
    }
    if (input.secret) {
      const stored = await getSecret(db, loadSecretsKey(), input.secret);
      if (stored === undefined) {
        return json({ error: `secret "${input.secret}" not found — store it first (npm run sources -- store-key)` }, 400);
      }
    }
    const row = await insertSource(db, { ...input, config });
    return json({ source: row }, 201);
  } catch (error) {
    return errorResponse(error);
  }
}
```

Create `web/src/app/api/sources/[id]/route.ts`:

```ts
import { headers } from "next/headers";
import { ADAPTERS } from "@kosha/adapters";
import { errorResponse, json } from "@/lib/http";
import { getUser } from "@/lib/session";
import { koshaDeps } from "@/lib/kosha";
import { getSecret, loadSecretsKey } from "@kosha/secrets";
import { getSource, updateSource, SourceConfigError } from "@kosha/sources";
import { parseSourcePatch } from "@/lib/sources";

export async function PATCH(request: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  const { id } = await ctx.params;
  try {
    const patch = parseSourcePatch(await request.json());
    const { db } = koshaDeps();
    const existing = await getSource(db, id);
    if (!existing) return json({ error: "no such source" }, 404);
    if (patch.config !== undefined) {
      const adapter = ADAPTERS[existing.adapter];
      if (!adapter) return json({ error: `source has unknown adapter "${existing.adapter}"` }, 500);
      try {
        patch.config = adapter.parseConfig(patch.config);
      } catch (error) {
        if (error instanceof SourceConfigError) return json({ error: error.message }, 400);
        throw error;
      }
      // Per-item entity overrides (spec §C2) must exist, same rule as POST.
      for (const ref of adapter.entityRefs?.(patch.config) ?? []) {
        if (!(await entityExists(db, ref))) {
          return json({ error: `entity "${ref}" (mailbox override) does not exist — add the person first (/users)` }, 400);
        }
      }
    }
    if (patch.secret) {
      const stored = await getSecret(db, loadSecretsKey(), patch.secret);
      if (stored === undefined) {
        return json({ error: `secret "${patch.secret}" not found — store it first (npm run sources -- store-key)` }, 400);
      }
    }
    const row = await updateSource(db, id, patch);
    return json({ source: row });
  } catch (error) {
    return errorResponse(error);
  }
}
```

Note: `updateSource`'s `secret` patch type is `string | null | undefined`; `parseSourcePatch` yields exactly that. The `patch.secret` truthiness check above skips the existence check for `null` (clearing) — intentional.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test -w web`
Expected: PASS. Then `npm test` (root) and `npm run typecheck` — all green.

- [ ] **Step 6: Commit**

```bash
git add web/src/lib/sources.ts web/src/lib/sources.test.ts web/src/app/api/sources/
git commit -m "feat(web): /api/sources config API (signed-in) (C2/C3)"
```

---

### Task 8: Docs + phase-close verification

**Files:**
- Modify: `docs/connectors-runbook.md` (new section after "Server nightly job")
- Modify: `docs/setup.md` §3

- [ ] **Step 1: Runbook section**

In `docs/connectors-runbook.md`, insert after the "Server nightly job" section (before "Legacy flat staging dirs"):

```markdown
## Server-side sources (worker)

The `worker` compose service pulls from configured **source instances**
(`sources` table) on an interval (`KOSHA_WORKER_INTERVAL_MS`, default 5 min)
and feeds every item through the same gated path as backfill:
`captureTurns` → validate → remember, with `backfilled_files` sha256 dedupe
and `derives-from`/`related` edges. Migrations stay app-only; the worker
never migrates and never deletes files (cleanup belongs to
nightly-sweep/backfill).

### One-time setup (admin)

1. Google Cloud: create a service account and enable **domain-wide
   delegation** for it, authorizing the four read scopes:
   `https://www.googleapis.com/auth/gmail.readonly`,
   `.../drive.readonly`, `.../chat.spaces.readonly`,
   `.../chat.messages.readonly`.
2. **Grant the service account access to the scoped resources** — delegation
   alone is not access. Share each configured Drive folder/shared drive with
   the service account's email, and add it to each named Chat space (or
   configure an impersonated subject with access). Without this, Drive lists
   nothing / returns forbidden and spaces are skipped as "not visible".
3. Store the key encrypted at rest (D0; needs `KOSHA_SECRETS_KEY`):

   ```bash
   npm run sources -- store-key --name google-sa --file sa-key.json
   ```

4. Add a source — scopes are explicit, so nothing ingests without them:

   ```bash
   npm run sources -- add --adapter google --entity someone --secret google-sa --enabled \
     --config '{"mailboxes":[{"email":"someone@corp.com","query":"label:team"}],"folders":[{"id":"1abc"}],"spaces":[{"name":"spaces/AAAA"}]}'
   ```

   Per-mailbox `entity` overrides the source entity for that mailbox's items.
5. `npm run sources -- list` shows cursors and last errors; `enable`/`disable`
   toggle (disabling is the delete — config rows are never hard-deleted).

### First-run semantics

- **Gmail:** a mailbox with a `query` runs that query once; without one, only
  mail arriving after enablement ingests (no whole-mailbox firehose).
- **Drive folders / Docs:** current folder contents ingest (a doc counts iff
  it lives in a configured folder); `modifiedTime` cursor afterwards. A
  shared-drive root can be supplied as a folder `id`.
- **Chat spaces:** all messages in the named space ingest once; message-time
  cursor afterwards.
- Per tick, each list call is capped (5 pages × 100). Gmail lists
  **newest-first**, so a capped tick stores the exact query + continuation
  page token (and the watermarks) in `gmailDrains` and the next tick resumes
  the drain with them; Drive lists oldest-first, so a capped tick drains
  naturally on the next tick. A page whose items fail holds the cursor so that
  page re-lists next tick (deduped by packet sha), instead of silently
  skipping older mail behind a newer cursor.

### Ops

- A failed item holds the source cursor for retry (`last_error` says so);
  re-listing is safe because processed items are sha-skipped.
- Worker service in `docker-compose.yml` (`npm run worker`): no port, no
  `/data` volume, never migrates.
- `sessions` adapter sources drain the nightly staging dir
  (`KOSHA_STAGING_DIR`) on the same loop; overlap with nightly-sweep is safe
  (sha dedupe), and the worker never deletes files.
```

- [ ] **Step 2: setup.md §3 note**

In `docs/setup.md` §3, append after the Phase 5 secrets paragraph (if Phase 5 has merged; otherwise after the recall-tuning knobs paragraph):

```markdown
Server-side source worker (Phase 6): the `worker` compose service pulls
configured Google/sessions sources on `KOSHA_WORKER_INTERVAL_MS` (default
300000). It needs `KOSHA_SECRETS_KEY` when sources reference stored
credentials. Manage sources with `npm run sources -- ...` — see
[connectors-runbook §Server-side sources](connectors-runbook.md#server-side-sources-worker).
```

- [ ] **Step 3: Full verification**

```bash
npm run typecheck && npm test
```

Expected: clean / green (root + web). Then confirm the phase-boundary invariants by hand:

```bash
grep -n "sources" src/schema.sql | head   # table present, additive
grep -c "DELETE FROM sources" -r src web scripts || true   # must be 0 — no hard deletes
git diff main --stat   # review the whole phase diff
```

- [ ] **Step 4: Commit**

```bash
git add docs/connectors-runbook.md docs/setup.md
git commit -m "docs: server-side sources runbook + setup notes (C2/C3)"
```

---

## Manual verification (after deploy, not unit-testable)

On a server with a real Google service account + delegation:

1. `npm run migrate` (app env), `docker compose up -d worker`.
2. Store a key, add a google source with one test mailbox + a narrow `query` (e.g. `label:kosha-test`), enable.
3. Wait one interval; `npm run sources -- list` shows no `last_error`; `recall` for a fact from the mail returns the gated memory with `derives-from` provenance.
4. Disable the source; confirm nothing more ingests; the row remains (`list` still shows it).
5. Kill the worker mid-run (SIGTERM); restart — no duplicate memories (sha dedupe), cursor logic intact.

## Out of scope (deliberate)

- Dashboard UI for sources/schedules (Phase 7 / D1 wraps this API).
- Per-user Google OAuth (v1 exclusion); sender-domain filtering; whole-domain ingestion.
- Backup sidecar/creds (Phase 8 / E1 — it consumes D0, not this phase).
- Worker-driven scheduling policies beyond the interval (on-change vs cron is D1's UI concern; the worker's per-source cursors already make every pass incremental).