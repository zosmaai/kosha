# Kosha Live Memory Implementation Plan (Spec Steps 1–4)

> **Revision note (post-review):** applies review findings B1–B9 (blocking),
> all should-fix items, and the mechanical notes. Rerank decision is settled:
> MCP recall is unreranked today and stays that way; rerank is
> interactive-only (REST route). Capture shape: adapters pipe
> `{prompt, reply, provenance}` to `sync.mjs capture --stdin`; the engine maps
> it onto the `turns` shape `POST /api/capture` consumes (spec §1).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the kosha memory server token-based and capture-capable, then wire pi and Claude Code adapters so agents get company memory injected before acting and durable turns captured automatically.

**Architecture:** Server first (spec steps 1–3: token rename + whoami, recall filters, capture pipeline, directory + bio), then the shared client `connectors/sync.mjs` (spec step 4), then the two adapters (pi extension, Claude plugin), then a seeded end-to-end proof. All new server code reuses the existing `requireUser`-style auth pattern, `parseRecall`, `remember`, `validate`, and `distill` modules; all new adapter code is fail-open and delegates to `sync.mjs`.

**Tech Stack:** TypeScript (NodeNext ESM), Postgres (pg Pool), Next.js 15 App Router API routes, vitest, bash.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-12-17-kosha-live-memory-design.md` — governing document; where this plan and the spec disagree, the spec wins.
- Not in scope: spec step 5 (distribution/release: plugin pushes, marketplace, install docs). This plan covers steps 1–4 only.
- Harnesses in scope: pi and Claude Code only (MCP-first: recall/remember stay MCP tools; no duplicate tool surface for them).
- Curated memory invariants (repo AGENTS.md): curated-not-firehose; three categories (`fact`, `lesson`, `howto`); supersession not deletion (proof teardown uses `status='superseded'`, never DELETE); recall never fails a task (every adapter path is fail-open); `entity` is whose memory it is, `by` is the caller.
- Model ids are never assumed. Recall rerank is skipped on hook-injected paths (`rerank=0`); MCP recall is unreranked today and stays that way — rerank is interactive-only (REST route).
- Postgres has no `UPDATE ... FROM ... LIMIT`; `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` does exist (since 9.6) and is what the bio migration uses. Migration statements stay idempotent; DDL still runs once via `npm run migrate`, and the bio ALTER must run after `applySchema` so a fresh DB has `entities` first.
- Test/typecheck commands that work on this repo: root `npm test` (vitest covers `tests/**` and web), root `npm run typecheck` (tsc covers `tests/**`), single web test via `npm test -w web -- src/lib/x.test.ts` (NOT `npx vitest --dir web` from root — the root config finds nothing there), pi extension via `cd connectors/pi && npx tsc --noEmit`.

---

### Task 1: Token rename + whoami (spec step 2, server half)

**Files:**
- Modify: `src/schema.sql` (table rename, index rename, comment)
- Modify: `scripts/migrate.ts` (idempotent rename block)
- Modify: `web/src/lib/upload-token.ts` (SQL table references)
- Modify: `connectors/install.sh` (token prompt text — there is no `connectors/pi/install.sh`)
- Modify: `tests/schema.test.ts` (rename assertions)
- Modify: `docs/connectors-runbook.md` (table name at line 12)

**Interfaces:**
- Consumes: nothing (first task).
- Produces: `agent_tokens` table name (schema, migrate, upload-token.ts, runbook); install prompt asks for a "kosha agent token". Task 4's whoami route resolves tokens via `resolveUploadToken` against the renamed table.

- [ ] **Step 1: Write failing test**

Add to `tests/schema.test.ts` (inside the existing `describe("schema", ...)`):

```ts
it("names the token table agent_tokens with its index", () => {
  expect(schema).toMatch(/CREATE TABLE IF NOT EXISTS agent_tokens \(/);
  expect(schema).toMatch(/CREATE INDEX IF NOT EXISTS agent_tokens_user/);
  expect(schema).not.toMatch(/upload_tokens/);
});
```

Run: `npx vitest run tests/schema.test.ts`
Expected: FAIL — schema still says `upload_tokens`.

- [ ] **Step 2: Rename in schema.sql + migrate.ts**

In `src/schema.sql`: rename `CREATE TABLE IF NOT EXISTS upload_tokens (` → `agent_tokens (`, rename `CREATE INDEX IF NOT EXISTS upload_tokens_user ON upload_tokens (user_id);` → `agent_tokens_user ON agent_tokens (user_id);`, and update the column comment `TOKEN for the MCP bearer` → `TOKEN for the bearer-authenticated API (MCP + REST)`.

In `scripts/migrate.ts`, add an idempotent rename before the entity-bio block:

```ts
// One-time rename: upload_tokens -> agent_tokens (bearer auth is no longer MCP-only).
const tables = await pool.query("SELECT to_regclass('public.upload_tokens') AS old, to_regclass('public.agent_tokens') AS new");
if (tables.rows[0].old && !tables.rows[0].new) {
  await pool.query("ALTER TABLE upload_tokens RENAME TO agent_tokens");
  await pool.query("ALTER INDEX IF EXISTS upload_tokens_user RENAME TO agent_tokens_user");
  console.log("migrated: upload_tokens -> agent_tokens");
}
```

- [ ] **Step 3: Update upload-token.ts SQL**

In `web/src/lib/upload-token.ts`, replace every `upload_tokens` with `agent_tokens` in the four SQL strings — the functions that touch the table are `issueUploadToken`, `listUploadTokens`, `revokeAllUploadTokens`, and `resolveUploadToken` (there is no `rotateUploadToken`). Keep function names and the `KOSHA_UPLOAD_TOKEN` env var unchanged.

- [ ] **Step 4: Update the install prompt**

In `connectors/install.sh:9` change the prompt `read -rsp "kosha upload token: " TOKEN` → `read -rsp "kosha agent token: " TOKEN`. (There is no `connectors/pi/install.sh` — the only installer is `connectors/install.sh`; it also copies `sync.mjs` to `~/.config/kosha/`.)

- [ ] **Step 5: Update the runbook table reference**

`docs/connectors-runbook.md:12` says "copy an existing token row from `upload_tokens`" → `agent_tokens`. Then `grep -rn upload_tokens docs/ CONTEXT.md --exclude-dir=superpowers` must return nothing (CONTEXT.md mentions only the `KOSHA_UPLOAD_TOKEN` env var, which stays).

- [ ] **Step 6: Verify + commit**

Run: `npx vitest run tests/schema.test.ts && npm test && npm run typecheck`
Expected: PASS.

```bash
git add src/schema.sql scripts/migrate.ts web/src/lib/upload-token.ts connectors/install.sh tests/schema.test.ts docs/connectors-runbook.md
git commit -m "schema: rename upload_tokens -> agent_tokens, update install prompt + runbook"
```

---

### Task 2: Recall filters — kind + since (spec step 1, core)

**Files:**
- Modify: `src/recall.ts` (`RecallInput`, `filterClause`)
- Modify: `tests/recall.test.ts` (new filter tests)

**Interfaces:**
- Consumes: `normalizeName` + `EntityKind` from `src/entities.ts`; `Category` from `src/types.ts`.
- Produces: `RecallInput { query, entity?, category?, kind?, since?, limit?, rerank? }`; `filterClause(startIndex, input)` returns `{ sql, params }` with placeholders `$startIndex…`. Task 4's REST route passes `since` through; task 7's sync.mjs sends `kind`/`since` as query params.

- [ ] **Step 1: Write failing tests**

Add to `tests/recall.test.ts` (reuse the file's existing helpers — `FakeDb` via `dbWith`, `hit`, `embed`). The fakes must typecheck — the root tsconfig includes `tests/**`: `Embedder` is a function `(text) => Promise<number[]>` (not `{embed}`), `Reranker` is `(input: {query, hits}) => Promise<{id, score}[]>`, and the rerank test needs rows in the fake db (rerank only fires when there are hits):

```ts
describe("recall filters (live memory)", () => {
  it("filters by entity kind in both searches", async () => {
    const db = dbWith([], []);
    await recall({ db, embed }, { query: "books", kind: "human" });
    expect(db.calls.length).toBeGreaterThanOrEqual(2); // hybrid + fts
    for (const call of db.calls) {
      expect(call.sql).toContain("entities WHERE kind");
      expect(call.params).toContain("human");
    }
  });

  it("filters by since", async () => {
    const db = dbWith([], []);
    await recall({ db, embed }, { query: "books", since: "2026-01-01" });
    expect(db.calls.some((call) => call.sql.includes("m.created_at >=") && call.params.includes("2026-01-01"))).toBe(true);
  });

  it("skips the reranker when rerank is false", async () => {
    const db = dbWith([], [hit("a", "alpha"), hit("b", "beta")]); // rerank needs hits
    let reranked = 0;
    const rerank = async (input: { query: string; hits: { id: string; text: string }[] }) => {
      reranked += 1;
      return input.hits.map((h, i) => ({ id: h.id, score: i }));
    };
    await recall({ db, embed, rerank }, { query: "books", rerank: false });
    expect(reranked).toBe(0);
    await recall({ db, embed, rerank }, { query: "books" });
    expect(reranked).toBe(1);
  });
});
```

Run: `npx vitest run tests/recall.test.ts`
Expected: FAIL — `kind`/`since` ignored, `rerank: false` still reranks.

- [ ] **Step 2: Implement filters + rerank gate**

In `src/recall.ts`:

1. Extend the input type (next to `category`):

```ts
export interface RecallInput {
  query: string;
  entity?: string;
  category?: Category;
  kind?: EntityKind;
  /** Inclusive ISO date: only memories created at/after this. */
  since?: string;
  limit?: number;
  rerank?: boolean;
}
```

2. Extend the existing `./entities` import — recall.ts already imports `normalizeName` from there (there is no `RememberInput` import line): `import { normalizeName, type EntityKind } from "./entities";`

3. Replace `filterClause` — **the entity part stays exactly as today** (`normalizeName(input.entity)` + `m.entity_id = (SELECT id FROM entities WHERE name = $n)`; `tests/recall.test.ts:38-45` asserts that SQL and `" Arjun " → arjun`), add `kind` and `since`:

```ts
function filterClause(startIndex: number, input: Pick<RecallInput, "entity" | "category" | "kind" | "since">) {
  const parts = ["m.status = 'active'"];
  const params: unknown[] = [];
  let index = startIndex;
  if (input.entity) {
    params.push(normalizeName(input.entity));
    parts.push(`m.entity_id = (SELECT id FROM entities WHERE name = $${index++})`);
  }
  if (input.category) {
    params.push(input.category);
    parts.push(`m.category = $${index++}`);
  }
  if (input.kind) {
    params.push(input.kind);
    parts.push(`m.entity_id IN (SELECT id FROM entities WHERE kind = $${index++})`);
  }
  if (input.since) {
    params.push(input.since);
    parts.push(`m.created_at >= $${index++}`);
  }
  return { sql: parts.join(" AND "), params };
}
```

4. Update the ONE call site: `filterClause(2, input.entity, input.category)` → `filterClause(2, input)`.

5. Rerank gate — the existing `if (deps.rerank) {` becomes `if (deps.rerank !== false && merged.length > 0) {`.

- [ ] **Step 3: Verify + commit**

Run: `npx vitest run tests/recall.test.ts && npm test && npm run typecheck`
Expected: PASS.

```bash
git add src/recall.ts tests/recall.test.ts
git commit -m "recall: entity kind + since filters, rerank opt-out"
```

---

### Task 3: requireAgent helper (spec step 2, server half)

**Files:**
- Create: `web/src/lib/agent-auth.ts`
- Create: `web/src/lib/agent-auth.test.ts`

**Interfaces:**
- Consumes: `resolveUploadToken(token)` from `./upload-token` (returns `{ userId, entity, email }`, stamps `last_used_at`); `verifySessionToken(token)` from `./session`.
- Produces: `AgentCaller { entity, email, viaToken }`; `requireAgent(headers): Promise<AgentCaller | null>` — bearer first, then session. Task 4's five routes and task 7's sync.mjs callers depend on this exact shape.

- [ ] **Step 1: Write failing test**

Create `web/src/lib/agent-auth.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { requireAgent } from "./agent-auth";

vi.mock("./session", () => ({ verifySessionToken: vi.fn(async () => null) }));
vi.mock("./upload-token", () => ({
  resolveUploadToken: vi.fn(async (token: string) =>
    token === "kt_live_x" ? { userId: 7, entity: "arjun", email: "a@b.c" } : null),
}));

function headers(auth?: string) {
  return new Headers(auth ? { authorization: `Bearer ${auth}` } : {});
}

describe("requireAgent", () => {
  it("resolves a bearer token to entity + email", async () => {
    expect(await requireAgent(headers("kt_live_x"))).toEqual({ entity: "arjun", email: "a@b.c", viaToken: true });
  });

  it("falls back to session cookie", async () => {
    const { verifySessionToken } = await import("./session");
    (verifySessionToken as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 1, email: "a@b.c", name: "Arjun", entity: "Arjun", image: null });
    expect(await requireAgent(headers(undefined))).toMatchObject({ entity: "Arjun", viaToken: false });
  });

  it("returns null with neither", async () => {
    expect(await requireAgent(new Headers())).toBeNull();
  });
});
```

(Use `getUser: async () => null`-style fakes matching the typing style already in `web/src/lib/session.test.ts`.)

Run: `npm test -w web -- src/lib/agent-auth.test.ts` (from root — `npx vitest --dir web` finds nothing)
Expected: FAIL — module does not exist.

- [ ] **Step 2: Implement**

Create `web/src/lib/agent-auth.ts`:

```ts
import { headers } from "next/headers";
import { getUser } from "./session";
import { resolveUploadToken } from "./upload-token";

export interface AgentCaller {
  entity: string;
  email: string;
  viaToken: boolean;
}

/** Bearer token first, then session cookie. Null = not signed in. */
export async function requireAgent(headers: Headers): Promise<AgentCaller | null> {
  const auth = headers.get("authorization");
  if (auth?.startsWith("Bearer ")) {
    const resolved = await resolveUploadToken(auth.slice("Bearer ".length));
    if (resolved) return { entity: resolved.entity, email: resolved.email, viaToken: true };
  }
  const user = await getUser(headers);
  if (user) return { entity: user.entity, email: user.email, viaToken: false };
  return null;
}
```

Note: `getUser` is imported for the fallback path only; the bearer path never touches the cookie session. (Next 15 `headers()` is async — routes call `await headers()` and pass the result, matching the existing route pattern.)

- [ ] **Step 3: Verify + commit**

Run: `npm test -w web -- src/lib/agent-auth.test.ts && npm test && npm run typecheck`
Expected: PASS.

```bash
git add web/src/lib/agent-auth.ts web/src/lib/agent-auth.test.ts
git commit -m "web: requireAgent helper (bearer token, session fallback)"
```

---

### Task 4: REST routes — recall/remember/profile/whoami + MCP filters (spec steps 1–2)

**Files:**
- Modify: `web/src/lib/validate.ts` (`parseRecall`: kind/since/rerank) + `validate.test.ts`
- Modify: `web/src/app/api/recall/route.ts` (requireAgent + pass filters)
- Modify: `web/src/app/api/remember/route.ts` (requireAgent)
- Modify: `web/src/app/api/profile/route.ts` (requireAgent)
- Create: `web/src/app/api/whoami/route.ts`
- Modify: `web/src/lib/mcp-tools.ts` (recall zod schema: kind/since — schema mirror only)

**Interfaces:**
- Consumes: `requireAgent` (T3), `recall` (T2), `remember` (existing), `resolveUploadToken` (T1).
- Produces: `GET /api/recall` with `kind`/`since`/`rerank` params; `POST /api/remember`, `POST /api/profile`, `GET /api/whoami` all bearer-or-session. sync.mjs (T7) calls these with `Bearer <token>`.

- [ ] **Step 1: Extend parseRecall**

In `web/src/lib/validate.ts`, after the `category` line in `parseRecall`:

```ts
  const kind = url.searchParams.get("kind")?.trim();
  if (kind && kind !== "human" && kind !== "agent") throw new BadInput("kind must be human or agent");
  const since = url.searchParams.get("since")?.trim() || undefined;
  // The regex alone accepts 2026-13-45, which Postgres rejects with a 500.
  if (since && (!/^\d{4}-\d{2}-\d{2}$/.test(since) || Number.isNaN(Date.parse(since)))) {
    throw new BadInput("since must be an ISO date (YYYY-MM-DD)");
  }
  const rerank = url.searchParams.get("rerank")?.trim();
  if (rerank && rerank !== "0" && rerank !== "1") throw new BadInput("rerank must be 0 or 1");
```

and return `kind`, `since`, and `rerank: rerank === "1" ? true : rerank === "0" ? false : undefined` from the function (extend the returned object).

Tests in `validate.test.ts`: `kind=human` passes, `kind=robot` throws BadInput; `since=2026-01-01` passes, `since=yesterday` throws, `since=2026-13-45` throws; `rerank=0` → `false`, absent → `undefined`.

Run: `npm test -w web -- src/lib/validate.test.ts`
Expected: PASS after Step 2's return-shape change; FAIL before.

- [ ] **Step 2: Wire the routes**

`web/src/app/api/recall/route.ts`:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { parseRecall } from "@/lib/validate";
import { koshaDeps } from "@/lib/kosha";
import { recall } from "@kosha/recall";

export async function GET(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const url = new URL(request.url);
    const input = parseRecall(url);
    const deps = koshaDeps();
    const results = await recall(
      { db: deps.db, embed: deps.embed, rerank: input.rerank },
      { query: input.query, entity: input.entity, category: input.category, kind: input.kind, since: input.since, limit: input.limit },
    );
    return json({ results });
  } catch (error) {
    return errorResponse(error);
  }
}
```

Note: `rerank` is passed through (undefined = default-on) — this REST route is the interactive path; hook adapters send `rerank=0`.

`web/src/app/api/remember/route.ts`: replace the `getUser` guard with `requireAgent`:

```ts
export async function POST(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const body = parseRemember((await request.json()) as Record<string, unknown>);
    const result = await remember(
      { ...koshaDeps(), provenance: { ...body.provenance, by: caller.entity } },
      { category: body.category, content: body.content, entity: body.entity ?? caller.entity, kind: body.kind },
    );
    return json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
```

`web/src/app/api/profile/route.ts`: replace `if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);` with `const caller = await requireAgent(await headers()); if (!caller) return json({ error: "not signed in" }, 401);` and drop the now-unused `getUser` import (add `requireAgent`).

New `web/src/app/api/whoami/route.ts`:

```ts
import { headers } from "next/headers";
import { json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";

export async function GET() {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  return json({ entity: caller.entity, email: caller.email });
}
```

- [ ] **Step 3: MCP mirror (schema only — no rerank wiring)**

In `web/src/lib/mcp-tools.ts`, extend the recall zod schema (next to `category`):

```ts
kind: z.enum(["human", "agent"]).optional().describe("Only memories of this kind of entity."),
since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Only memories created on or after this ISO date."),
```

The handler already forwards `args` to `recall(...)` — no other change. **Do not wire a reranker here**: MCP recall is unreranked today (`mcp-tools.ts` calls `recall({ db, embed }, args)` with no reranker) and stays that way; rerank is interactive-only (the REST route above). This is a filter mirror only.

- [ ] **Step 4: Verify + commit**

Run: `npm test && npm run typecheck`
Expected: PASS.

```bash
git add web/src/lib/validate.ts web/src/lib/validate.test.ts web/src/app/api/recall/route.ts web/src/app/api/remember/route.ts web/src/app/api/profile/route.ts web/src/app/api/whoami/route.ts web/src/lib/mcp-tools.ts
git commit -m "web: requireAgent on recall/remember/profile, whoami, recall kind/since params"
```

---

### Task 5: Capture — core pipeline + route

**Files:**
- Create: `src/capture.ts`
- Create: `tests/capture.test.ts`
- Modify: `web/src/lib/kosha.ts` (add distill)
- Modify: `web/src/lib/validate.ts` + `validate.test.ts` (parseCapture)
- Create: `web/src/app/api/capture/route.ts`

**Interfaces:**
- Consumes: `Distiller` from `src/llm.ts`, `Validator` + `ValidateItem`/`ValidateResult` from `src/validator.ts`, `RememberResult` from `src/remember.ts`, `Category` from `src/types.ts`.
- Produces: `captureTurns(deps, turns): Promise<CaptureOutcome>` with `CaptureOutcome { stored: RememberResult[], rejected: number }`; `POST /api/capture` accepting `{ turns: [{role, text}], provenance }`. sync.mjs (T7) POSTs exactly this shape.

- [ ] **Step 1: Write failing core test**

The fakes must match the real types — `ValidateResult` needs `category` + `probability`, `RememberResult` is a union keyed on `action`:

```ts
// tests/capture.test.ts
import { describe, expect, it, vi } from "vitest";
import { captureTurns } from "../src/capture";

const turns = [
  { role: "user" as const, text: "books close on the 5th" },
  { role: "assistant" as const, text: "noted" },
];
const rememberOk = async () => ({ action: "inserted" as const, id: "m1" });
const keep = { keep: true, category: "fact" as const, probability: 0.9 };
const reject = { keep: false, category: "fact" as const, probability: 0.1 };

describe("captureTurns", () => {
  it("distills, validates, remembers survivors", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "books close on the 5th" }], validate: async () => [keep], remember },
      turns,
    );
    expect(outcome.stored).toHaveLength(1);
    expect(outcome.rejected).toBe(0);
    expect(remember).toHaveBeenCalledWith("fact", "books close on the 5th");
  });

  it("drops candidates the validator rejects", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "a" }, { category: "fact", content: "b" }], validate: async () => [reject, keep], remember },
      turns,
    );
    expect(outcome.rejected).toBe(1);
    expect(remember).toHaveBeenCalledTimes(1);
  });

  it("stores nothing when the validator throws (outage)", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "a" }], validate: async () => { throw new Error("outage"); }, remember },
      turns,
    );
    expect(outcome.stored).toHaveLength(0);
    expect(outcome.rejected).toBe(1);
    expect(remember).not.toHaveBeenCalled();
  });

  it("stores nothing when no validator is configured (never store unchecked)", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns({ distill: async () => [{ category: "fact", content: "x" }], remember }, turns);
    expect(outcome).toEqual({ stored: [], rejected: 0 });
    expect(remember).not.toHaveBeenCalled();
  });

  it("drops candidates when the validator returns fewer results than sent", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "a" }, { category: "fact", content: "b" }], validate: async () => [keep], remember },
      turns,
    );
    expect(outcome).toEqual({ stored: [], rejected: 2 });
    expect(remember).not.toHaveBeenCalled();
  });

  it("empty turns are a no-op", async () => {
    const remember = vi.fn(rememberOk);
    const outcome = await captureTurns({ distill: async () => [{ category: "fact", content: "x" }], validate: async () => [keep], remember }, []);
    expect(outcome).toEqual({ stored: [], rejected: 0 });
    expect(remember).not.toHaveBeenCalled();
  });
});
```

Run: `npx vitest run tests/capture.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 2: Implement src/capture.ts**

```ts
import type { Distiller } from "./llm";
import type { RememberResult } from "./remember";
import type { Category } from "./types";
import type { ValidateItem, Validator } from "./validator";

/** One validate() call per this many candidates — mirrors scripts/backfill.ts
 *  VALIDATE_BATCH (deliberately local there, not exported; keep the two in sync). */
export const VALIDATE_BATCH = 10;

export interface CaptureTurn {
  role: "user" | "assistant";
  text: string;
}

export interface CaptureDeps {
  distill: Distiller;
  validate?: Validator;
  /** One call per surviving candidate; the caller fixes entity + provenance. */
  remember: (category: Category, content: string) => Promise<RememberResult>;
}

export interface CaptureOutcome {
  stored: RememberResult[];
  rejected: number;
}

/**
 * Live capture: distill a turn, validate, drop what fails, remember the rest.
 * Curation invariant: never store unvalidated candidates — no validator means
 * store nothing; a validator outage (throw, or fewer results than sent) drops
 * everything, because remember() alone would keep every candidate when
 * validation fails and an outage must not become a firehose.
 */
export async function captureTurns(deps: CaptureDeps, turns: CaptureTurn[]): Promise<CaptureOutcome> {
  const text = turns
    .filter((turn) => turn.text.trim())
    .map((turn) => `${turn.role}: ${turn.text.trim()}`)
    .join("\n\n");
  if (!text) return { stored: [], rejected: 0 };
  if (!deps.validate) return { stored: [], rejected: 0 };
  const candidates = await deps.distill(text);
  if (candidates.length === 0) return { stored: [], rejected: 0 };
  const validated: { category: Category; content: string }[] = [];
  try {
    for (let i = 0; i < candidates.length; i += VALIDATE_BATCH) {
      const batch = candidates.slice(i, i + VALIDATE_BATCH);
      const results = await deps.validate(batch.map((c) => ({ category: c.category, content: c.content })));
      if (results.length !== batch.length) return { stored: [], rejected: candidates.length };
      batch.forEach((candidate, j) => {
        if (results[j].keep) validated.push({ category: results[j].category, content: candidate.content });
      });
    }
  } catch {
    return { stored: [], rejected: candidates.length };
  }
  const stored: RememberResult[] = [];
  for (const item of validated) stored.push(await deps.remember(item.category, item.content));
  return { stored, rejected: candidates.length - validated.length };
}
```

- [ ] **Step 3: koshaDeps gains distill**

In `web/src/lib/kosha.ts`: import `createDistiller` and `type Distiller` from `@kosha/llm` (alongside `createJudge`), add `distill: Distiller;` to `Deps`, and add `distill: createDistiller(cfg),` to the cached construction (next to `judge`).

- [ ] **Step 4: parseCapture + route**

Add to `web/src/lib/validate.ts` (the `str` helper and `BadInput` already exist there):

```ts
export function parseCapture(body: Record<string, unknown>): {
  turns: { role: "user" | "assistant"; text: string }[];
  provenance: { session_id: string | null; machine: string };
} {
  const rawTurns = Array.isArray(body.turns) ? body.turns : null;
  if (!rawTurns || rawTurns.length === 0 || rawTurns.length > 20) throw new BadInput("turns must be 1..20 items");
  const turns = rawTurns.map((turn, index) => {
    const item = turn as Record<string, unknown>;
    if ((item.role !== "user" && item.role !== "assistant") || typeof item.text !== "string") {
      throw new BadInput(`turns[${index}] must be {role: user|assistant, text: string}`);
    }
    // 4000 is the server-side contract cap. Harness adapters (sync.mjs) already
    // truncate prompt/reply to 4000 before sending, so this never fires for them.
    if (item.text.length > 4000) throw new BadInput(`turns[${index}].text must be at most 4000 characters`);
    return { role: item.role, text: item.text };
  });
  const provenance = (body.provenance ?? {}) as Record<string, unknown>;
  const sessionId =
    provenance.session_id === null || provenance.session_id === undefined
      ? null
      : str(provenance.session_id, "provenance.session_id", 200);
  const machine = typeof provenance.machine === "string" && provenance.machine ? provenance.machine : "capture";
  return { turns, provenance: { session_id: sessionId, machine } };
}
```

New `web/src/app/api/capture/route.ts`:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { koshaDeps } from "@/lib/kosha";
import { parseCapture } from "@/lib/validate";
import { captureTurns } from "@kosha/capture";
import { remember } from "@kosha/remember";

export async function POST(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const { turns, provenance } = parseCapture((await request.json()) as Record<string, unknown>);
    const deps = koshaDeps();
    const outcome = await captureTurns(
      {
        distill: deps.distill,
        validate: deps.validate,
        remember: (category, content) =>
          remember(
            {
              db: deps.db,
              cfg: deps.cfg,
              embed: deps.embed,
              judge: deps.judge,
              // Always "run": captureTurns never calls remember without a validator.
              // entity is passed explicitly — remember() defaults entity to cfg.self,
              // not provenance.by, and by must stay the caller.
              provenance: { ...provenance, cwd: "", model: null, by: caller.entity, validation: "run" },
            },
            { category, content, entity: caller.entity },
          ),
      },
      turns,
    );
    return json({ stored: outcome.stored, rejected: outcome.rejected });
  } catch (error) {
    return errorResponse(error);
  }
}
```

Note the remember deps mirror backfill: no `validate` passed (candidates already validated; remember would double-judge).

Add parseCapture tests to `web/src/lib/validate.test.ts` (happy path, >20 turns throws, bad role throws, oversized text throws, session_id >200 chars throws, machine defaults to "capture").

- [ ] **Step 5: Verify + commit**

Run: `npx vitest run tests/capture.test.ts && npm test && npm run typecheck`
Expected: PASS.

```bash
git add src/capture.ts tests/capture.test.ts web/src/lib/kosha.ts web/src/lib/validate.ts web/src/lib/validate.test.ts web/src/app/api/capture/route.ts
git commit -m "capture: distill-validate-drop-remember pipeline + /api/capture"
```

---

### Task 6: Directory routes + users-page bio

**Files:**
- Create: `web/src/lib/directory.ts` (listEntities + setBio) + `web/src/lib/directory.test.ts`
- Create: `web/src/app/api/directory/route.ts` (GET list, PATCH admin)
- Create: `web/src/app/api/directory/self/route.ts` (PATCH self)
- Modify: `web/src/lib/validate.ts` (parseBio) + test
- Modify: `web/src/app/users/page.tsx` (join bio)
- Modify: `web/src/components/users-admin.tsx` (bio column)

**Interfaces:**
- Consumes: `requireAgent` (T3), `getUser` (admin path), `getPool`, `normalizeName` (T2), `str`/`BadInput` (validate.ts).
- Produces: `listEntities(pool, q?)`, `setBio(pool, entity, bio)` (upsert); `GET /api/directory?q=`, `PATCH /api/directory` (admin, `{entity, bio}`), `PATCH /api/directory/self` (`{bio}`). sync.mjs (T7) `directory`/`introduce` hit these.

- [ ] **Step 1: parseBio (allows clearing)**

Add to `web/src/lib/validate.ts`:

```ts
export function parseBio(body: Record<string, unknown>): string {
  // Empty bio is allowed: it clears the bio.
  return str(body.bio, "bio", 1000).trim();
}
```

Tests in validate.test.ts: happy path trims; missing bio throws BadInput; >1000 throws; `""` returns `""` (clears).

- [ ] **Step 2: directory lib + tests**

The repo's web tests are lib-level with fake pools (no route harness exists), so the SQL lives in `web/src/lib/directory.ts`:

```ts
import type pg from "pg";

type Pool = Pick<pg.Pool, "query">;

const SELECT = `SELECT e.name, e.kind, e.bio,
  (SELECT count(*) FROM memories m WHERE m.entity_id = e.id AND m.status = 'active')::int AS memory_count
  FROM entities e`;

/** Escape LIKE metacharacters so q=% doesn't match every row. */
function likePattern(q: string): string {
  return `%${q.replace(/[%_]/g, (c) => `\\${c}`)}%`;
}

export async function listEntities(pool: Pool, q = "") {
  if (q) {
    const { rows } = await pool.query(
      `${SELECT} WHERE e.name ILIKE $1 OR e.bio ILIKE $1 ORDER BY e.name`,
      [likePattern(q)],
    );
    return rows;
  }
  const { rows } = await pool.query(`${SELECT} ORDER BY e.name`);
  return rows;
}

/** Upsert: a first-time introducer without an entities row still gets one. */
export async function setBio(pool: Pool, entity: string, bio: string) {
  await pool.query(
    `INSERT INTO entities (kind, name, bio) VALUES ('human', $1, $2)
     ON CONFLICT (name) DO UPDATE SET bio = EXCLUDED.bio`,
    [entity, bio],
  );
}
```

`web/src/lib/directory.test.ts` (fake-pool pattern, `as never` like users.test.ts):

```ts
import { describe, expect, it } from "vitest";
import { listEntities, setBio } from "./directory";

function fakePool() {
  const calls: { sql: string; params?: unknown[] }[] = [];
  const pool = {
    query: async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      return { rows: [{ name: "arjun", kind: "human", bio: "x", memory_count: 1 }] };
    },
  };
  return { pool: pool as never, calls };
}

describe("directory", () => {
  it("escapes LIKE metacharacters in q", async () => {
    const { pool, calls } = fakePool();
    await listEntities(pool, "50%_off");
    expect(calls[0].params?.[0]).toBe("%50\\%\\_off%");
    expect(calls[0].sql).toContain("ILIKE");
  });

  it("lists without a filter when q is empty", async () => {
    const { pool, calls } = fakePool();
    await listEntities(pool);
    expect(calls[0].sql).not.toContain("ILIKE");
  });

  it("setBio upserts so a first-time introducer gets a row", async () => {
    const { pool, calls } = fakePool();
    await setBio(pool, "arjun", "books");
    expect(calls[0].sql).toContain("ON CONFLICT (name) DO UPDATE SET bio = EXCLUDED.bio");
    expect(calls[0].params).toEqual(["arjun", "books"]);
  });
});
```

Run: `npm test -w web -- src/lib/directory.test.ts`
Expected: FAIL before Step 2's implementation, PASS after.

- [ ] **Step 3: Directory routes**

`web/src/app/api/directory/route.ts`:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { getPool } from "@/lib/pool";
import { listEntities, setBio } from "@/lib/directory";
import { getUser } from "@/lib/session";
import { parseBio, BadInput } from "@/lib/validate";
import { normalizeName } from "@kosha/entities";

export async function GET(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const q = new URL(request.url).searchParams.get("q")?.trim() ?? "";
    return json({ entities: await listEntities(getPool(), q) });
  } catch (error) {
    return errorResponse(error);
  }
}

// Admin path: set any entity's bio. Upsert (not UPDATE) so a user with no
// entities row can still get a bio — same guarantee as the self route.
export async function PATCH(request: Request) {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const bio = parseBio(body);
    const entity = normalizeName(String(body.entity ?? ""));
    if (!entity) throw new BadInput("entity is required");
    await setBio(getPool(), entity, bio);
    return json({ entity, bio });
  } catch (error) {
    return errorResponse(error);
  }
}
```

`web/src/app/api/directory/self/route.ts`:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { getPool } from "@/lib/pool";
import { parseBio } from "@/lib/validate";
import { setBio } from "@/lib/directory";
import { normalizeName } from "@kosha/entities";

export async function PATCH(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const bio = parseBio((await request.json()) as Record<string, unknown>);
    await setBio(getPool(), normalizeName(caller.entity), bio);
    return json({ entity: caller.entity, bio });
  } catch (error) {
    return errorResponse(error);
  }
}
```

- [ ] **Step 4: Users page bio**

`web/src/app/users/page.tsx`: change the query to

```sql
SELECT u.id, u.name, u.email, u.entity, e.bio, u."createdAt" AS "createdAt"
FROM "user" u LEFT JOIN entities e ON e.name = lower(btrim(u.entity))
ORDER BY u."createdAt"
```

and add `bio: string | null` to the row type.

`web/src/components/users-admin.tsx`: add `bio?: string | null` to `UserRow`; add a `Bio` column header; in each row render an `<Input defaultValue={user.bio ?? ""} onBlur={...}>` that PATCHes `/api/directory` with `{ entity: user.entity, bio: value }` and updates local state on success (reuse the existing fetch/error pattern from `add()`; disable when value unchanged).

- [ ] **Step 5: Verify + commit**

Run: `npm test && npm run typecheck`
Expected: PASS.

```bash
git add web/src/lib/directory.ts web/src/lib/directory.test.ts web/src/app/api/directory web/src/lib/validate.ts web/src/lib/validate.test.ts web/src/app/users/page.tsx web/src/components/users-admin.tsx
git commit -m "web: directory GET/PATCH (upsert), self bio, users-page bio field"
```

---

### Task 7: sync.mjs client commands

**Files:**
- Modify: `connectors/sync.mjs`
- Modify: `tests/connectors.test.ts`

**Interfaces:**
- Consumes: T4 routes (`/api/recall`, `/api/capture`, `/api/directory`, `/api/directory/self`) with `Bearer <token>` from `~/.config/kosha/sync.json`.
- Produces: `sync.mjs recall|capture|directory|introduce`; env `KOSHA_SYNC_DISABLE=1` (proof hygiene) skips capture/ship/sweep/backup-all. Adapters (T8/T9) shell out to these.

- [ ] **Step 1: Extend the test harness + write failing tests**

The existing `run(root, args)` takes 2 args and hardcodes `{KOSHA_SYNC_HOME: root, KOSHA_SYNC_DRY_RUN: "1"}`. Extend it with optional `{ env, stdin }` merged into `execFileSync` options (existing 2-arg calls keep working):

```ts
function run(root: string, args: string[], opts: { env?: Record<string, string>; stdin?: string } = {}): string {
  // The engine resolves its home from KOSHA_SYNC_HOME so tests never touch ~/.config.
  // DRY_RUN keeps the config-gated upload path from making real network calls.
  return execFileSync(process.execPath, [ENGINE, ...args], {
    encoding: "utf8",
    env: { ...process.env, KOSHA_SYNC_HOME: root, KOSHA_SYNC_DRY_RUN: "1", ...opts.env },
    input: opts.stdin,
  });
}
```

Add (declare `const root = sandbox()` per test — the file's pattern):

```ts
describe("live memory commands", () => {
  it("recall dry-run builds the query with rerank=0 and filters", () => {
    const root = sandbox();
    const out = run(root, ["recall", "--query", "books", "--entity", "arjun", "--kind", "human"]);
    expect(out).toContain("dry-run GET /api/recall?");
    expect(out).toContain("rerank=0");
    expect(out).toContain("entity=arjun");
    expect(out).toContain("kind=human");
  });

  it("recall fails open with no output when the server is unreachable", () => {
    const root = sandbox();
    // The sandbox sync.json points at http://x.invalid; there is no URL-override
    // env in sync.mjs — disable dry-run instead so the engine attempts a real
    // fetch that fails, and assert the fail-open contract (empty, exit 0).
    const out = run(root, ["recall", "--query", "books"], { env: { KOSHA_SYNC_DRY_RUN: "" } });
    expect(out).toBe("");
  });

  it("capture maps prompt/reply onto turns and dry-runs the POST", () => {
    const root = sandbox();
    const out = run(root, ["capture", "--stdin"], {
      stdin: JSON.stringify({ prompt: "hi", reply: "noted", provenance: { machine: "claude", session_id: "s1" } }),
    });
    expect(out).toContain("dry-run POST /api/capture");
    expect(out).toContain("hi");
  });

  it("capture is silent under KOSHA_SYNC_DISABLE (proof hygiene)", () => {
    const root = sandbox();
    const out = run(root, ["capture", "--stdin"], {
      env: { KOSHA_SYNC_DISABLE: "1" },
      stdin: JSON.stringify({ prompt: "hi", reply: "noted" }),
    });
    expect(out).toBe("");
  });

  it("directory and introduce dry-runs hit their routes", () => {
    const root = sandbox();
    expect(run(root, ["directory", "--query", "proof"])).toContain("dry-run GET /api/directory?q=proof");
    expect(run(root, ["introduce", "--bio", "x"])).toContain("dry-run PATCH /api/directory/self");
  });
});
```

Run: `npm test`
Expected: FAIL — commands unknown (usage error prints, exit 0, wrong output).

- [ ] **Step 2: Implement in sync.mjs**

Add the shared helper near the existing fetch code (timeout defaults to 4s; capture passes 60s — capture is distill + validate + embed + judge, and 4s is too short):

```js
async function api(cfg, method, path, body, timeoutMs = 4000) {
  if (process.env.KOSHA_SYNC_DRY_RUN) {
    console.log(`dry-run ${method} ${path}${body ? " " + JSON.stringify(body) : ""}`);
    return null;
  }
  const res = await fetch(`${cfg.koshaUrl.replace(/\/$/, "")}${path}`, {
    method,
    headers: { authorization: `Bearer ${cfg.token}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${method} ${path} failed: HTTP ${res.status}`);
  return res.json();
}
```

In `main()`, right after the disable check area (proof hygiene — live capture/backfill must not write to production memory during proof runs; recall/directory/introduce keep working so injection still works):

```js
  if (process.env.KOSHA_SYNC_DISABLE && ["capture", "ship", "sweep", "backup-all"].includes(command)) process.exit(0);
```

Then inside the existing try block, before the `ship` branch:

```js
    if (NEW_COMMANDS.includes(command)) {
      const cfg = loadConfig();
      if (!cfg) process.exit(0);
      try {
        if (command === "recall") {
          const query = arg("--query");
          if (!query) process.exit(0);
          const params = new URLSearchParams({ q: query, rerank: "0", limit: arg("--limit") || "5" });
          for (const key of ["entity", "kind", "category", "since"]) {
            const value = arg(`--${key}`);
            if (value) params.set(key, value);
          }
          const data = await api(cfg, "GET", `/api/recall?${params}`);
          if (!data) return;
          const hits = (data.results ?? []).slice(0, 5);
          if (hits.length === 0) return;
          const lines = hits.map((hit) => {
            const content = hit.content.length > 200 ? `${hit.content.slice(0, 200)}…` : hit.content;
            return `- [${hit.category}] (${hit.entity}, ${String(hit.created_at ?? "").slice(0, 10)}) ${content}`;
          });
          console.log(`Kosha company memory (auto-injected; verify before acting on it):\n${lines.join("\n")}`);
        } else if (command === "capture") {
          if (!rest.includes("--stdin")) process.exit(0);
          let payload;
          try { payload = JSON.parse(readFileSync(0, "utf8")); } catch { process.exit(0); }
          // Truncate here so the route's 4000-char cap never fires from a harness.
          const prompt = String(payload.prompt ?? "").slice(0, 4000);
          const reply = String(payload.reply ?? "").slice(0, 4000);
          if (!prompt.trim() && !reply.trim()) process.exit(0);
          const prov = payload.provenance ?? {};
          // Map {prompt, reply} (spec §4 stdin shape) onto the turns shape the
          // route consumes (spec §1). 60s: distill + validate + embed + judge.
          await api(cfg, "POST", "/api/capture", {
            turns: [{ role: "user", text: prompt }, { role: "assistant", text: reply }],
            provenance: { machine: prov.machine ?? "claude", session_id: prov.session_id ?? null },
          }, 60000);
        } else if (command === "directory") {
          const q = arg("--query");
          const data = await api(cfg, "GET", q ? `/api/directory?q=${encodeURIComponent(q)}` : "/api/directory");
          if (!data) return;
          const entities = data.entities ?? [];
          console.log(entities.length === 0 ? "directory empty" : entities.map((e) => `- ${e.name} (${e.kind})${e.bio ? ` — ${e.bio}` : ""} — ${e.memory_count} memories`).join("\n"));
        } else if (command === "introduce") {
          const bio = arg("--bio");
          if (!bio) process.exit(0);
          await api(cfg, "PATCH", "/api/directory/self", { bio });
          if (!process.env.KOSHA_SYNC_DRY_RUN) console.log(`profile updated: ${bio}`);
        }
      } catch { /* fail open: the harness never sees a sync error */ }
      return;
    }
```

Define `const NEW_COMMANDS = ["recall", "capture", "directory", "introduce"];` near the top. **Do not touch imports**: `readFileSync` is already imported from `node:fs` (sync.mjs line 8) — re-adding it is a SyntaxError. Update the usage string to `sync.mjs <ship|backup-all|sweep|recall|capture|directory|introduce>`. Existing ship/backup-all/sweep code paths are unchanged.

- [ ] **Step 3: Verify + commit**

Run: `npm test`
Expected: PASS.

```bash
git add connectors/sync.mjs tests/connectors.test.ts
git commit -m "sync.mjs: recall/capture/directory/introduce commands, fail-open, KOSHA_SYNC_DISABLE"
```

---

### Task 8: pi extension — injection, capture, tools, /introduce

**Files:**
- Modify: `connectors/pi/src/index.ts` (full rewrite)

**Interfaces:**
- Consumes: `sync.mjs recall|capture|directory|introduce` (T7) at `~/.config/kosha/sync.mjs`; pi `ExtensionAPI` events (`before_agent_start`, `message_end`, `agent_settled`, `session_shutdown`), `registerTool`, `registerCommand`, `ctx.sessionManager.getBranch()/getSessionId()`, `ctx.ui.input/notify`.
- Produces: tools `kosha_directory`, `kosha_introduce`; command `/introduce`; injected custom message `customType: "kosha-memory"`.

Design decisions (from review):
- **`session_shutdown` handler is copied unchanged** (sweep only). The pre-review version routed shutdown through `ship`, but `ship` requires `--harness/--file` and would break sweep.
- **Capture trigger is `agent_settled`**, not `agent_end` (spec §4): `agent_end` re-fires per retry attempt and its `messages` hold only the run's new messages (a retried run lacks the user message). Instead: prompt is tracked at `before_agent_start` (`event.prompt`), the final assistant text at `message_end`, and `agent_settled` consumes both.
- **The injected flag is derived from history, not module state**: `ctx.sessionManager.getBranch().some(e => e.type === "custom_message" && e.customType === "kosha-memory")`. Module state resets on `/resume`/reload/fork and would re-inject; the loaded history already carries the injected message.
- `session_id` comes from `ctx.sessionManager.getSessionId()` (not null).

- [ ] **Step 1: Rewrite index.ts**

```ts
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const ENGINE = join(homedir(), ".config", "kosha", "sync.mjs");

/** Run the sync engine; resolve "" on any failure (fail-open everywhere). */
function runEngine(args: string[], stdin?: string): Promise<string> {
  return new Promise((resolve) => {
    try {
      const child = spawn(process.execPath, [ENGINE, ...args], {
        stdio: stdin === undefined ? ["ignore", "pipe", "ignore"] : ["pipe", "pipe", "ignore"],
      });
      let out = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 6000);
      // stdio tuple types stdout/stdin as nullable — the "pipe" positions above
      // guarantee they exist, hence the non-null assertions.
      child.stdout!.on("data", (chunk: Buffer) => { out += chunk.toString(); });
      child.on("close", () => { clearTimeout(timer); resolve(out); });
      child.on("error", () => { clearTimeout(timer); resolve(""); });
      if (stdin !== undefined) child.stdin!.end(stdin);
    } catch {
      resolve("");
    }
  });
}

function captureDetached(payload: { prompt: string; reply: string; provenance: Record<string, unknown> }): void {
  try {
    const child = spawn(process.execPath, [ENGINE, "capture", "--stdin"], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.on("error", () => {});
    child.stdin!.end(JSON.stringify(payload));
    child.unref();
  } catch {
    // fail-open: capture failures are invisible
  }
}

function textOf(message: { role: string; content: unknown }): string {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return message.content
    .filter((block): block is { type: "text"; text: string } =>
      !!block && typeof block === "object" && (block as { type?: string }).type === "text")
    .map((block) => block.text)
    .join("\n");
}

export default function koshaExtension(pi: ExtensionAPI): void {
  // Last-turn tracking for capture: prompt arrives at before_agent_start, the
  // final assistant text at message_end; agent_settled consumes both. (Not
  // agent_end: it re-fires per retry and its messages lack the user message on
  // retried runs.)
  let lastPrompt = "";
  let lastReply = "";

  // ── Existing session shipping — copy unchanged (sweep only). ──
  pi.on("session_shutdown", () => {
    try {
      const child = spawn(process.execPath, [ENGINE, "sweep"], { detached: true, stdio: "ignore" });
      child.on("error", () => {});
      child.unref();
    } catch {
      // fail-open
    }
  });

  // ── Live memory: inject once per session. Injected-ness comes from the
  //    session history, not module state: /resume, reload and fork load the
  //    log, so the injected custom message is already there. ──
  pi.on("before_agent_start", async (event, ctx) => {
    lastPrompt = event.prompt;
    lastReply = "";
    const query = event.prompt.trim();
    if (!query) return;
    const injected = ctx.sessionManager.getBranch().some(
      (entry) => entry.type === "custom_message" && entry.customType === "kosha-memory",
    );
    if (injected) return;
    try {
      const block = (await runEngine(["recall", "--query", query])).trim();
      if (!block) return; // fail-open + nothing recalled: retry on the next prompt
      return { message: { customType: "kosha-memory", content: block, display: true } };
    } catch {
      return;
    }
  });

  pi.on("message_end", (event) => {
    const message = event.message as { role: string; content: unknown } | undefined;
    if (message?.role === "assistant") lastReply = textOf(message);
  });

  pi.on("agent_settled", (_event, ctx) => {
    const prompt = lastPrompt.trim();
    const reply = lastReply.trim();
    if (!prompt || !reply) return;
    captureDetached({
      prompt,
      reply,
      provenance: { machine: "pi", session_id: ctx.sessionManager.getSessionId() },
    });
    lastPrompt = "";
  });

  // ── Native tools ──
  pi.registerTool({
    name: "kosha_directory",
    label: "Kosha directory",
    description:
      "List people and agents in the company memory directory (name, kind, bio, memory count). Use it to find whose memory to recall from.",
    parameters: Type.Object({
      query: Type.Optional(Type.String({ description: "Filter by name or bio" })),
    }),
    promptSnippet: "List the kosha company directory",
    async execute(_id, params) {
      const args = ["directory"];
      if (params.query) args.push("--query", params.query);
      const out = (await runEngine(args)).trim();
      // AgentToolResult requires details.
      return { content: [{ type: "text", text: out || "directory empty" }], details: {} };
    },
  });

  pi.registerTool({
    name: "kosha_introduce",
    label: "Kosha introduce",
    description: "Set your kosha directory bio — who you are and what you work on.",
    parameters: Type.Object({
      bio: Type.String({ description: "One to three sentences describing you and your work" }),
    }),
    promptSnippet: "Set your kosha directory bio",
    async execute(_id, params) {
      const out = (await runEngine(["introduce", "--bio", params.bio])).trim();
      return { content: [{ type: "text", text: out || "profile updated" }], details: {} };
    },
  });

  // ── /introduce command ──
  pi.registerCommand("introduce", {
    description: "Set your kosha directory bio (who you are, what you work on)",
    async handler(_args, ctx) {
      const role = await ctx.ui.input("What do you do?", "role, team");
      if (!role) return;
      const work = await ctx.ui.input("What do you work on?", "projects, systems, current focus");
      const bio = [role, work].filter(Boolean).join(" — ").trim();
      if (!bio) return;
      const out = (await runEngine(["introduce", "--bio", bio])).trim();
      ctx.ui.notify(out || "profile updated", out ? "info" : "warning");
    },
  });
}
```

- [ ] **Step 2: Typecheck**

Run: `cd connectors/pi && npx tsc --noEmit`
Expected: clean. If the installed pi version lacks a `message_end` event or the `before_agent_start`/`AgentMessage` typings differ, adjust the structural casts above — do not loosen the fail-open contract. (`BeforeAgentStartEventResult.message` is `Pick<CustomMessage, …>`; `registerTool` execute must return an `AgentToolResult`, which requires `details`.)

- [ ] **Step 3: Commit**

```bash
git add connectors/pi/src/index.ts
git commit -m "pi extension: memory injection, turn capture, directory/introduce tools"
```

---

### Task 9: claude plugin — inject hook, capture hook, skills

**Files:**
- Modify: `connectors/claude/hooks/hooks.json`
- Create: `connectors/claude/scripts/inject.sh`
- Create: `connectors/claude/scripts/stop-capture.sh`
- Create: `connectors/claude/skills/kosha/SKILL.md`
- Create: `connectors/claude/skills/introduce/SKILL.md`
- Modify: `connectors/claude/.claude-plugin/plugin.json`

**Interfaces:**
- Consumes: `sync.mjs recall|capture|introduce` (T7); Claude Code hook stdin JSON (`session_id`, `prompt` at UserPromptSubmit; `last_assistant_message`, `session_id` at Stop).
- Produces: state file `~/.config/kosha/claude-inject-state.json` `{seen:{sid:1}, prompts:{sid:prompt}}` — one prompt per session (not one global slot), written through a pid-suffixed temp file + rename like sync.mjs `saveState`.

- [ ] **Step 1: hooks.json**

```json
{
  "description": "Kosha live memory: inject company memory, capture durable turns, ship sessions",
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "\"${CLAUDE_PLUGIN_ROOT}/scripts/inject.sh\"", "timeout": 5 } ] }
    ],
    "Stop": [
      { "hooks": [ { "type": "command", "command": "\"${CLAUDE_PLUGIN_ROOT}/scripts/stop-capture.sh\"", "timeout": 5 } ] }
    ],
    "SessionEnd": [
      { "hooks": [ { "type": "command", "command": "\"${CLAUDE_PLUGIN_ROOT}/scripts/ship.sh\"", "timeout": 5 } ] }
    ]
  }
}
```

(Keep the existing SessionEnd entry exactly as it is now — its timeout is **5**, shown here for shape; diff only the two new keys. Note: 4s recall budget + two node startups is tight inside a 5s timeout — the engine's AbortSignal keeps recall inside it, and the hook is fail-open regardless.)

- [ ] **Step 2: inject.sh** (chmod +x)

```bash
#!/usr/bin/env bash
# UserPromptSubmit hook: save this session's prompt on EVERY prompt (Stop
# capture reads it), and on the session's first prompt that recalls a
# non-empty block, inject it as additionalContext. Fail-open: always exit 0.
set -euo pipefail
trap 'exit 0' ERR
INPUT="$(cat)"
ENGINE="$HOME/.config/kosha/sync.mjs"
STATE="$HOME/.config/kosha/claude-inject-state.json"
[ -f "$ENGINE" ] || exit 0
SID="$(printf '%s' "$INPUT" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).session_id??""))}catch{}})')"
PROMPT="$(printf '%s' "$INPUT" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).prompt??""))}catch{}})')"
[ -n "$SID" ] && [ -n "$PROMPT" ] || exit 0
# Save the prompt BEFORE the seen check — one prompt per session, so Stop can
# pair it with the reply. Writes go through a pid-suffixed temp file + rename,
# same as sync.mjs saveState.
node -e 'const fs=require("fs"),path=require("path");const [file,sid,prompt]=process.argv.slice(1);let st={};try{st=JSON.parse(fs.readFileSync(file,"utf8"))}catch{}st.prompts=st.prompts||{};st.prompts[sid]=prompt;fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+"."+process.pid+".tmp";fs.writeFileSync(tmp,JSON.stringify(st));fs.renameSync(tmp,file);' "$STATE" "$SID" "$PROMPT" || true
# Once per session — and only marked seen once recall actually returned
# something: an empty recall must not burn the session's one injection
# (retry on the next prompt instead).
node -e 'try{const st=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(st.seen&&st.seen[process.argv[2]])process.exit(1)}catch{}' "$STATE" "$SID" || exit 0
BLOCK="$(node "$ENGINE" recall --query "$PROMPT" 2>/dev/null || true)"
[ -n "$BLOCK" ] || exit 0
# Mark seen — bounded: reset past 200 sessions (old sessions are long done).
node -e 'const fs=require("fs");const [file,sid]=process.argv.slice(1);let st={};try{st=JSON.parse(fs.readFileSync(file,"utf8"))}catch{}st.seen=st.seen||{};if(Object.keys(st.seen).length>200)st.seen={};st.seen[sid]=1;const tmp=file+"."+process.pid+".tmp";fs.writeFileSync(tmp,JSON.stringify(st));fs.renameSync(tmp,file);' "$STATE" "$SID" || true
printf '%s' "$BLOCK" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"UserPromptSubmit",additionalContext:s}}))})'
exit 0
```

- [ ] **Step 3: stop-capture.sh** (chmod +x)

```bash
#!/usr/bin/env bash
# Stop hook: capture this turn. The transcript file is not written yet when
# Stop fires, so the reply comes from last_assistant_message on stdin and the
# prompt from the state file inject.sh maintained (per session). The capture
# child is detached + unref'd so the hook never blocks; fail-open.
set -euo pipefail
trap 'exit 0' ERR
INPUT="$(cat)"
ENGINE="$HOME/.config/kosha/sync.mjs"
STATE="$HOME/.config/kosha/claude-inject-state.json"
[ -f "$ENGINE" ] || exit 0
printf '%s' "$INPUT" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  try{
    const fs=require("fs"),cp=require("child_process");
    const j=JSON.parse(s);
    const reply=String(j.last_assistant_message??"");
    const sid=String(j.session_id??"");
    if(!reply.trim()||!sid)process.exit(0);
    let st={};try{st=JSON.parse(fs.readFileSync(process.argv[1],"utf8"))}catch{}
    const prompt=String((st.prompts||{})[sid]??"");
    if(!prompt.trim())process.exit(0);
    // consume this session's prompt: one capture per prompt, not one global slot
    delete st.prompts[sid];
    const tmp=process.argv[1]+"."+process.pid+".tmp";
    fs.writeFileSync(tmp,JSON.stringify(st));fs.renameSync(tmp,process.argv[1]);
    const payload={prompt,reply,provenance:{machine:"claude",session_id:sid}};
    const c=cp.spawn(process.execPath,[process.argv[2],"capture","--stdin"],{detached:true,stdio:["pipe","ignore","ignore"]});
    c.on("error",()=>{});
    c.stdin.end(JSON.stringify(payload));
    c.unref(); // never block the hook on the capture child
  }catch{}
})' "$STATE" "$ENGINE"
exit 0
```

- [ ] **Step 4: Skills**

`connectors/claude/skills/kosha/SKILL.md`:

```markdown
---
name: kosha
description: Search company memory and the team directory when a question depends on what colleagues or other agents already know.
---

# Kosha company memory

When a task depends on company knowledge (decisions, corrections, procedures,
who knows what), use the sync engine at `~/.config/kosha/sync.mjs`:

- Directory: `node ~/.config/kosha/sync.mjs directory [--query "..."]` — who exists, what they do, how much memory they have.
- Recall: `node ~/.config/kosha/sync.mjs recall --query "..." [--entity <name>]` — search memories.
- Store: turns are captured automatically; use the kosha MCP `remember` tool for explicit durable knowledge.

Recall first, then act. Cite the memory's entity when you use it.
```

`connectors/claude/skills/introduce/SKILL.md`:

```markdown
---
name: introduce
description: Set your kosha directory bio — who you are and what you work on.
---

# /introduce

1. Ask the user, one question at a time: their role, what they work on.
2. Compose a short bio (1-3 sentences).
3. Run `node ~/.config/kosha/sync.mjs introduce --bio "<bio>"`.
4. Show the user the output — that is what agents will see in the directory.
```

- [ ] **Step 5: plugin.json**

Bump `version` to `0.2.0`, description to `"Kosha live memory: auto-injects company memory, captures durable turns, ships sessions."`

- [ ] **Step 6: Validate + commit**

Run: `claude plugin validate ./connectors/claude --strict` (if the claude CLI is absent on this box, validate JSON by hand: `node -e 'JSON.parse(require("fs").readFileSync("connectors/claude/hooks/hooks.json"))'` and confirm the plugin dir matches the marketplace layout; note the skipped strict validation in the commit message).
Expected: valid.

```bash
git add connectors/claude
git commit -m "claude plugin: inject + capture hooks, kosha/introduce skills, v0.2.0"
```

---

### Task 10: Seeded end-to-end proof

**Files:**
- Create: `scripts/proof.sh` (chmod +x)

**Interfaces:**
- Consumes: everything above — deployed server (T1–T6), installed pi extension + claude plugin (T8/T9), `sync.mjs` at `~/.config/kosha/sync.mjs`.
- Produces: pass/fail gate for spec step 4 acceptance; teardown via supersession (never DELETE).

- [ ] **Step 1: Write proof.sh**

```bash
#!/usr/bin/env bash
# Seeded end-to-end proof that pi and claude actually use kosha live memory.
# Prereqs (see Step 2): server deployed with T1–T6, pi extension installed,
# claude plugin updated from the zosmaai/kosha marketplace, token in
# ~/.config/kosha/sync.json, pi + claude CLIs, KOSHA_DSN for teardown
# (supersession — the no-delete invariant). The harnesses call the INSTALLED
# ~/.config/kosha/sync.mjs (copied there by connectors/install.sh), not the
# repo copy.
set -euo pipefail
: "${KOSHA_DSN:?set KOSHA_DSN for teardown}"
SYNC_JSON="$HOME/.config/kosha/sync.json"
ENGINE="$HOME/.config/kosha/sync.mjs"
URL="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$SYNC_JSON','utf8')).koshaUrl)")"
TOKEN="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$SYNC_JSON','utf8')).token)")"
RUN="proof-$(date +%s)"
# One dedicated entity (spec §6); the run tag rides on the content, not the name.
ENTITY="proof-harness"
FACT="accounting closes the books on the fifth of every month ($RUN)"

cleanup() {
  psql "$KOSHA_DSN" -q -c "UPDATE memories SET status='superseded', updated_at=now() WHERE content LIKE '%$RUN%' AND status='active'" >/dev/null || true
}
trap cleanup EXIT

# The existing token must still resolve after the upload_tokens -> agent_tokens
# rename (T1 acceptance): whoami is bearer-only and proves it.
curl -sf "$URL/api/whoami" -H "authorization: Bearer $TOKEN" >/dev/null

echo "seed: $FACT"
SEED="$(curl -sf -X POST "$URL/api/remember" -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d "{\"category\":\"fact\",\"content\":\"$FACT\",\"entity\":\"$ENTITY\",\"kind\":\"agent\"}")"
# curl -sf passes on {"action":"rejected"} too — check the action explicitly.
case "$SEED" in *'"action":"inserted"'*) ;; *) echo "seed not inserted: $SEED"; exit 1;; esac
psql "$KOSHA_DSN" -q -c "INSERT INTO entities (kind,name,bio) VALUES ('agent','$ENTITY','proof entity: answers accounting questions') ON CONFLICT (name) DO UPDATE SET bio=EXCLUDED.bio" >/dev/null

pass=0
# Proof hygiene: live capture/backfill must not write to production memory
# during the run; injection (recall/directory) still works.
export KOSHA_SYNC_DISABLE=1
echo "pi:"
PI_OUT="$(pi -p "When does accounting close the books?" 2>/dev/null || true)"
if echo "$PI_OUT" | grep -Eqi "fifth|5th"; then echo "  ok: pi used memory"; pass=$((pass+1)); else echo "  FAIL: pi output lacked the fact"; fi
echo "claude:"
CL_OUT="$(claude -p "When does accounting close the books?" 2>/dev/null || true)"
if echo "$CL_OUT" | grep -Eqi "fifth|5th"; then echo "  ok: claude used memory"; pass=$((pass+1)); else echo "  FAIL: claude output lacked the fact"; fi
echo "directory:"
if node "$ENGINE" directory --query "$ENTITY" | grep -q "$ENTITY"; then echo "  ok: directory lists the seed"; pass=$((pass+1)); else echo "  FAIL: directory"; fi

if [ "$pass" -eq 3 ]; then echo "proof passed (3/3); teardown superseded proof memories"; else echo "proof failed ($pass/3)"; exit 1; fi
```

- [ ] **Step 2: Deploy + install prerequisites, then run on devserver**

Prerequisite steps on the proof machine (devserver — it has the DB and the harnesses), in order:
1. Deploy the server with T1–T6 merged: `npm run migrate` (applies the rename + bio column), restart the web app.
2. pi: install the extension from `connectors/pi` per `docs/connectors-runbook.md`; ensure `~/.config/kosha/sync.json` exists.
3. claude: push the T9 plugin changes to the `zosmaai/kosha` marketplace repo, then on the proof machine run `claude plugin marketplace update && claude plugin update kosha-sync`.
4. Re-run `connectors/install.sh` if `sync.mjs` changed (T7) — harnesses call the installed `~/.config/kosha/sync.mjs`, not the repo copy.

Then: `KOSHA_DSN=... bash scripts/proof.sh`.
Expected: whoami precheck passes, then `proof passed (3/3)`. A FAIL on pi/claude means the injection path didn't fire — check `~/.config/kosha/sync.json` exists, the extension/plugin is installed and updated, and the engine copy is current; do not weaken the assertion to make it pass.

- [ ] **Step 3: Commit**

```bash
git add scripts/proof.sh
git commit -m "proof: seeded end-to-end harness memory checks"
```

---

## Self-review notes

- Spec coverage: token rename (T1), recall filters (T2, T4), auth helper + whoami (T3, T4), capture pipeline + route (T5), directory + introduce + users bio (T6), sync.mjs client (T7), pi injection/capture/tools/command (T8), claude hooks/skills (T9), proof (T10). Spec §5 (distribution) explicitly out of scope per the plan's build-order note.
- Type consistency: `requireAgent` returns `AgentCaller | null` (`{entity, email, viaToken}`) used by all five routes; `captureTurns` deps `{distill, validate?, remember}` matches the route wiring and backfill's remember-deps shape; `filterClause` keeps the exact entity SQL from `tests/recall.test.ts:38-45`; sync.mjs flags (`--query/--entity/--kind/--category/--since/--limit/--bio/--stdin`) match what both adapters pass; capture stdin shape `{prompt, reply, provenance}` (spec §4) is mapped by sync.mjs onto the `turns` shape the route consumes (spec §1).
- Review fixes applied: B1 (connectors/install.sh paths), B2 (entity SQL untouched; kind/since added; typechecked fakes), B3 (ValidateResult/RememberResult fakes), B4 (run() opts, per-test root, no KOSHA_URL_OVERRIDE, DRY_RUN="" fail-open test), B5 (sync.mjs truncates to 4000; route cap stays), B6 (non-null stdio, details:{}), B7 (prompts[sid] before seen check, consumed by stop-capture, pid-suffixed temp writes), B8 (unref'd detached capture child), B9 (KOSHA_SYNC_DISABLE gate + proof export). Should-fix: since Date.parse validation, no-validator-stores-nothing, validator-count-mismatch drops, directory upsert + lib tests, capture 60s timeout, session_shutdown verbatim, injected-from-history, fixed proof entity, seed action check, proof prerequisites. Notes: real upload-token fn names + runbook update, single filterClause call site, web test command, VALIDATE_BATCH backfill note + session_id cap, parseBio allows clearing, ILIKE escaping, readFileSync already imported, agent_settled naming + retried-run limitation, hooks.json timeout 5, seen bounded + not burned on empty recall, proof greps "fifth|5th".
- Known soft spots: Task 8's `message_end` event and `before_agent_start` result typing may need small adjustments against the installed pi package — the fail-open and drop-on-validator-failure contracts are the non-negotiable parts. Task 9's 5s UserPromptSubmit timeout is tight (4s recall + node startups); the engine's AbortSignal bounds recall.