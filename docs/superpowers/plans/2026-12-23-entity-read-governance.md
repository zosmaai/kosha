# Entity Read Governance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add entity-level read governance to Kosha: when a dashboard-enabled flag is on, members see only their own entity's memory plus all `public` entities; admins see everything. Writes stay open (unchanged invariant).

**Architecture:** One shared SQL predicate (`visibilityClause`) injected at every read site that returns memory content (MCP recall/profile, REST recall/profile/graph, dashboard Overview + profile pages, curation chains), driven by a `ViewerScope` resolved once per request from the `accessControl` settings row + strict admin env list. Flag off = byte-for-byte today's behavior.

**Tech Stack:** TypeScript, Postgres (schema.sql + idempotent `ALTER ... IF NOT EXISTS` in scripts/migrate.ts), Next.js App Router (web/), vitest (root `tests/` for core, `web/src/lib/*.test.ts` for web libs), existing `FakeDb` test double.

**Roadmap:** None

**Phase:** Single-plan implementation

**Spec:** `docs/superpowers/specs/2026-12-23-entity-read-governance-design.md` (branch `access-control`)

**Testing approach (repo convention):** this repo unit-tests libs with `FakeDb` and has `routes.test.ts` for a few API routes (`web/src/app/api/*/routes.test.ts`). Gating logic lives in testable units (`src/access.ts`, `src/recall.ts`, `src/profile.ts`, `web/src/lib/access.ts`, `web/src/lib/curation.ts`, `web/src/lib/directory.ts`); routes/pages/MCP handlers are thin wiring verified by `npm run typecheck`, plus two route tests where the arithmetic is risky (gated graph placeholder shift, strict settings gate — Task 7 Step 3, Task 9 Step 6). Spec §5's "each call site is gated" is satisfied by the shared clause + per-call-site wiring shown here.

---

## File Structure

**Create:**
- `src/access.ts` — `ViewerScope`, `visibilityClause()`, `strictIsAdmin()` (core, no I/O)
- `tests/access.test.ts`
- `web/src/lib/access.ts` — `viewerScope()` resolver (reads settings row + env)
- `web/src/lib/access.test.ts`

**Modify:**
- `src/schema.sql` — `entities.visibility` column
- `scripts/migrate.ts` — idempotent ALTER for existing DBs
- `src/settings.ts` — `accessControl` setting key/row/parse; widen `getSettings` to `Pick<Db, "query">`
- `web/src/lib/settings.ts` — `validateKey` case for `accessControl`
- `src/recall.ts` — `scope?: ViewerScope` on input; clause in `filterClause` (covers vector, FTS, and chain traversal)
- `src/profile.ts` — `scope?: ViewerScope` on input; clause
- `web/src/lib/curation.ts` — `scope?` param; clause on superseded-chains query
- `web/src/lib/mcp-tools.ts` — recall/profile handlers pass scope
- `web/src/app/api/recall/route.ts`, `web/src/app/api/profile/route.ts`, `web/src/app/api/graph/route.ts` — pass scope / inject clause
- `web/src/app/graph/page.tsx` — scope for "Newest memories" + curationStats
- `web/src/app/profile/[entity]/page.tsx` — scope for profile()
- `web/src/lib/directory.ts` — `setVisibility()` upsert
- `web/src/app/api/directory/route.ts` — PATCH accepts `visibility` (strict-admin gated)
- `web/src/components/users-admin.tsx` — Access column (admin-only)
- `web/src/app/users/page.tsx` — select `e.visibility`, pass `admin` prop
- `web/src/components/settings-form.tsx` + `web/src/app/api/settings/route.ts` — enable switch (strict-admin gated)
- `docs/users.md`, `AGENTS.md` — docs

---

### Task 1: Core access module

**Files:**
- Create: `src/access.ts`
- Test: `tests/access.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/access.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { strictIsAdmin, visibilityClause } from "../src/access";

describe("visibilityClause", () => {
  it("is empty when scope is absent or gating is off", () => {
    expect(visibilityClause(undefined, "e", 2)).toEqual({ sql: "", params: [] });
    expect(visibilityClause({ gated: false, callerEntity: "arjun", isAdmin: false }, "e", 2)).toEqual({
      sql: "",
      params: [],
    });
  });

  it("emits the alias-aware predicate with caller and admin params", () => {
    const scope = { gated: true, callerEntity: "dev-1", isAdmin: false };
    expect(visibilityClause(scope, "e", 4)).toEqual({
      sql: "(e.visibility = 'public' OR e.name = $4 OR $5::boolean)",
      params: ["dev-1", false],
    });
  });
});

describe("strictIsAdmin", () => {
  it("fails closed when the list is unset or empty", () => {
    expect(strictIsAdmin("arjun@zosma.ai", "")).toBe(false);
    expect(strictIsAdmin("arjun@zosma.ai", "  ")).toBe(false);
  });

  it("matches case-insensitively and trims", () => {
    expect(strictIsAdmin("Arjun@Zosma.ai", " other@x.com, arjun@zosma.ai ")).toBe(true);
    expect(strictIsAdmin("dev@zosma.ai", "arjun@zosma.ai")).toBe(false);
    expect(strictIsAdmin(undefined, "arjun@zosma.ai")).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/access.test.ts`
Expected: FAIL — cannot resolve `../src/access`.

- [ ] **Step 3: Write the implementation**

Create `src/access.ts`:

```ts
/** Who is asking, resolved by the web layer once per request. The core never
 *  reads settings or env itself. */
export interface ViewerScope {
  /** True when access control is enabled; false = no predicate anywhere. */
  gated: boolean;
  /** Normalized entity name of the caller; their own memory is always visible. */
  callerEntity: string;
  isAdmin: boolean;
}

/**
 * SQL fragment + params that hide `restricted` entities from non-admins.
 * Empty when scope is absent or gating is off, so call sites behave exactly
 * as before governance. `alias` is the entities alias in the query;
 * `startIndex` is the first free $n for the two params.
 */
export function visibilityClause(
  scope: ViewerScope | undefined,
  alias: string,
  startIndex: number,
): { sql: string; params: unknown[] } {
  if (!scope || !scope.gated) return { sql: "", params: [] };
  return {
    sql: `(${alias}.visibility = 'public' OR ${alias}.name = $${startIndex} OR $${startIndex + 1}::boolean)`,
    params: [scope.callerEntity, scope.isAdmin],
  };
}

/**
 * Strict admin gate for governance: the email must be listed in
 * KOSHA_ADMIN_EMAILS; unset/empty means NO admins (fail-closed). Deliberately
 * NOT web/src/lib/admin.ts isAdmin, which is fail-open (unset = any signed-in
 * user) — reusing it would fail governance open exactly when prod is
 * unconfigured.
 */
export function strictIsAdmin(email: string | undefined, adminEmails: string): boolean {
  if (!email) return false;
  const allow = adminEmails
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return allow.includes(email.toLowerCase());
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/access.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/access.ts tests/access.test.ts
git commit -m "feat(access): visibility clause + strict admin helper"
```

---

### Task 2: Visibility column + accessControl setting

**Files:**
- Modify: `src/schema.sql:3-9` (entities CREATE TABLE)
- Modify: `scripts/migrate.ts` (after the bio ALTER)
- Modify: `src/settings.ts:15-24,46-60` (keys/rows/parse/getSettings)
- Modify: `web/src/lib/settings.ts` (validateKey switch)
- Test: `tests/settings.test.ts`, `tests/migrate.test.ts`, `tests/schema.test.ts`

- [ ] **Step 1: Write the failing tests**

Append to `tests/schema.test.ts` (inside the existing `describe("schema", ...)`):

```ts
  it("declares entity visibility with its check", () => {
    expect(schema).toMatch(/visibility\s+text NOT NULL DEFAULT 'public' CHECK \(visibility IN \('public', 'restricted'\)\)/);
  });
```

Append to `tests/migrate.test.ts` (inside the existing `describe("runMigrations", ...)`):

```ts
  it("adds the visibility column only after the schema has created entities (fresh-DB safe)", async () => {
    const db = new FakeDb();
    await runMigrations(db, 768);
    const sqls = db.calls.map((c) => c.sql);
    const create = sqls.findIndex((s) => s.includes("CREATE TABLE IF NOT EXISTS entities"));
    const alter = sqls.findIndex((s) => s.includes("ADD COLUMN IF NOT EXISTS visibility"));
    expect(create).toBeGreaterThan(-1);
    expect(alter).toBeGreaterThan(create);
  });
```

Append to `tests/settings.test.ts` (inside `describe("getSettings", ...)`):

```ts
  it("maps the accessControl.enabled row to accessControl; non-boolean rows are dropped", async () => {
    const db = new FakeDb(() => [
      { key: "accessControl.enabled", value: true },
      { key: "accessControl.enabled", value: "yes" }, // second row same key: stale, dropped
    ]);
    // getSettings keeps the LAST parsed value per key; the "yes" row throws in
    // parseRowValue and is skipped, leaving the true row's value.
    expect((await getSettings(db)).accessControl).toBe(true);
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/schema.test.ts tests/migrate.test.ts tests/settings.test.ts`
Expected: the three new tests FAIL (no visibility column, no ALTER, `accessControl` undefined).

- [ ] **Step 3: Add the column to schema.sql**

In `src/schema.sql`, inside `CREATE TABLE IF NOT EXISTS entities`, add the visibility line after `bio`:

```sql
CREATE TABLE IF NOT EXISTS entities (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text NOT NULL CHECK (kind IN ('human', 'agent')),
  name       text NOT NULL UNIQUE,
  bio        text NOT NULL DEFAULT '',
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'restricted')),
  created_at timestamptz NOT NULL DEFAULT now()
);
```

- [ ] **Step 4: Add the idempotent ALTER to scripts/migrate.ts**

In `scripts/migrate.ts`, immediately after the bio ALTER block (`ALTER TABLE entities ADD COLUMN IF NOT EXISTS bio ...`), add:

```ts
  // Entity visibility (read governance). Same fresh-DB ordering rule as bio:
  // a fresh DB gets the column from CREATE TABLE first, an existing DB here.
  await db.query(
    `ALTER TABLE entities ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'restricted'))`,
  );
```

- [ ] **Step 5: Plumb the accessControl setting**

In `src/settings.ts`:

1. `RuntimeSettings` interface — add after `decisionEndpoint?: string;`:

```ts
  /** Entity-level read governance kill-switch (settings row accessControl.enabled).
   *  Absent/false = off. DB-only: no env default. */
  accessControl?: boolean;
```

2. `SETTING_KEYS` — append `"accessControl"`:

```ts
export const SETTING_KEYS = ["recallMinScore", "recallFusionWeights", "recallRerank", "decisionEndpoint", "accessControl"] as const;
```

3. `SETTING_ROWS` — add:

```ts
  accessControl: "accessControl.enabled",
```

4. `parseRowValue` switch — add a case before the closing brace:

```ts
    case "accessControl": {
      if (typeof value !== "boolean") throw new Error("settings: accessControl.enabled must be a boolean");
      return [key, value];
    }
```

5. `getSettings` loop — insert before the final `else`:

```ts
      else if (key === "accessControl") out.accessControl = value as boolean;
```

6. Widen the `getSettings` signature so web pages holding a `Pick<Db, "query">` can call it (getSettings only uses `db.query`):

```ts
export async function getSettings(db: Pick<Db, "query">): Promise<RuntimeSettings> {
```

In `web/src/lib/settings.ts`, add to the `validateKey` switch (follow the existing boolean-key style):

```ts
    case "accessControl":
      if (typeof value !== "boolean") throw new Error("accessControl must be a boolean");
      return value;
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `npx vitest run tests/schema.test.ts tests/migrate.test.ts tests/settings.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/schema.sql scripts/migrate.ts src/settings.ts web/src/lib/settings.ts tests/schema.test.ts tests/migrate.test.ts tests/settings.test.ts
git commit -m "feat(schema): entities.visibility column + accessControl setting"
```

---

### Task 3: Gate recall

**Files:**
- Modify: `src/recall.ts:104-140` (RecallInput + filterClause)
- Test: `tests/recall.test.ts`

- [ ] **Step 1: Write the failing tests**

Append to the `describe("recall", ...)` block in `tests/recall.test.ts`:

```ts
  it("hides restricted entities from members when gated", async () => {
    const db = dbWith([], []);
    await recall({ db, embed }, { query: "books", scope: { gated: true, callerEntity: "dev-1", isAdmin: false } });
    const [vector, fts] = db.calls;
    for (const call of [vector, fts]) {
      expect(call.sql).toContain("e.visibility = 'public' OR e.name = $2 OR $3::boolean");
      expect(call.params?.[1]).toBe("dev-1");
      expect(call.params?.[2]).toBe(false);
    }
  });

  it("adds no visibility predicate when gating is off", async () => {
    const db = dbWith([], []);
    await recall({ db, embed }, { query: "books", scope: { gated: false, callerEntity: "dev-1", isAdmin: false } });
    expect(db.calls[0].sql).not.toContain("visibility");
  });
```

Also modify the existing supersession-chain test (the one whose FakeDb answers `memory_edges` and `m.id = ANY` queries): add `scope: { gated: true, callerEntity: "dev-1", isAdmin: false }` to its `recall(...)` input, and after the call assert the neighbor fetch is gated. Note `neighborIds()` (the `memory_edges` query) deliberately does NOT call `filterClause` — edge ids are internal and re-enter through `fetchLinked`, which re-applies the predicate — so assert on `m.id = ANY` only:

```ts
    const neighbor = db.calls.find((c) => c.sql.includes("m.id = ANY"));
    expect(neighbor!.sql).toContain("e.visibility = 'public' OR e.name = $2 OR $3::boolean");
```

(Adjust the filter to the exact SQL shapes that test already dispatches on; the point is that neighbor fetches are gated, not just the seed searches.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/recall.test.ts`
Expected: new tests FAIL (no `scope` on input / no predicate).

- [ ] **Step 3: Implement**

In `src/recall.ts`:

1. Add the import at the top:

```ts
import { visibilityClause, type ViewerScope } from "./access";
```

2. `RecallInput` — add after `rerank?: boolean;`:

```ts
  /** Viewer scope for access control; absent or gated=false = ungated. */
  scope?: ViewerScope;
```

3. `filterClause` — widen the Pick and append the clause before the return:

```ts
function filterClause(
  startIndex: number,
  input: Pick<RecallInput, "entity" | "category" | "kind" | "since" | "scope">,
  activeOnly = true,
) {
  const parts = activeOnly ? ["m.status = 'active'"] : [];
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
  const vis = visibilityClause(input.scope, "e", index);
  if (vis.sql) {
    parts.push(vis.sql);
    params.push(...vis.params);
  }
  return { sql: parts.join(" AND "), params };
}
```

No other change needed: both searches and the chain-traversal fetch (`fetchLinked` via `linkFilters`) build their WHERE from `filterClause`. `neighborIds()` (the `memory_edges` query) stays ungated — it returns edge ids, not content, and its ids re-enter through `fetchLinked`, which re-applies the predicate. (Verify `linkFilters` in the chain-resolution path passes the same `input` — it does.)

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/recall.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/recall.ts tests/recall.test.ts
git commit -m "feat(recall): gate restricted entities behind viewer scope"
```

---

### Task 4: Gate profile

**Files:**
- Modify: `src/profile.ts:20-40`
- Test: `tests/profile.test.ts`

- [ ] **Step 1: Write the failing tests**

Append to `describe("profile", ...)` in `tests/profile.test.ts`:

```ts
  it("hides restricted entities from members when gated", async () => {
    const db = new FakeDb(() => []);
    await profile({ db }, { entity: "ceo", scope: { gated: true, callerEntity: "dev-1", isAdmin: false } });
    expect(db.calls[0].sql).toContain("e.visibility = 'public' OR e.name = $3 OR $4::boolean");
    expect(db.calls[0].params).toEqual(["ceo", 201, "dev-1", false]);
  });

  it("shifts visibility params after an optional category filter", async () => {
    const db = new FakeDb(() => []);
    await profile({ db }, { entity: "ceo", category: "fact", scope: { gated: true, callerEntity: "dev-1", isAdmin: true } });
    expect(db.calls[0].sql).toContain("m.category = $3");
    expect(db.calls[0].sql).toContain("e.name = $4 OR $5::boolean");
    expect(db.calls[0].params).toEqual(["ceo", 201, "fact", "dev-1", true]);
  });

  it("adds no predicate when gating is off", async () => {
    const db = new FakeDb(() => []);
    await profile({ db }, { entity: "ceo", scope: { gated: false, callerEntity: "dev-1", isAdmin: false } });
    expect(db.calls[0].sql).not.toContain("visibility");
    expect(db.calls[0].params).toEqual(["ceo", 201]);
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/profile.test.ts`
Expected: new tests FAIL.

- [ ] **Step 3: Implement**

In `src/profile.ts`:

1. Add the import:

```ts
import { visibilityClause, type ViewerScope } from "./access";
```

2. Widen the input type:

```ts
export async function profile(
  deps: { db: Db },
  input: { entity: string; category?: Category; scope?: ViewerScope },
): Promise<ProfileResult> {
```

3. After the `categoryFilter` block, before the query:

```ts
  const vis = visibilityClause(input.scope, "e", params.length + 1);
  const visibilityFilter = vis.sql ? ` AND ${vis.sql}` : "";
  params.push(...vis.params);
```

4. Interpolate into the WHERE (before ORDER BY):

```ts
     WHERE e.name = $1 AND m.status = 'active'${categoryFilter}${visibilityFilter}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/profile.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/profile.ts tests/profile.test.ts
git commit -m "feat(profile): gate restricted entities behind viewer scope"
```

---

### Task 5: Web viewer-scope resolver

**Files:**
- Create: `web/src/lib/access.ts`
- Test: `web/src/lib/access.test.ts`

- [ ] **Step 1: Write the failing test**

Create `web/src/lib/access.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { viewerScope } from "./access";

function fakeDb(rows: { key: string; value: unknown }[] | "throw") {
  return {
    query: async () => {
      if (rows === "throw") throw new Error('relation "settings" does not exist');
      return rows;
    },
  };
}

describe("viewerScope", () => {
  it("gates only when the accessControl row is true; admin comes from the strict env list", async () => {
    process.env.KOSHA_ADMIN_EMAILS = "arjun@zosma.ai";
    try {
      const on = await viewerScope(fakeDb([{ key: "accessControl.enabled", value: true }]) as never, {
        entity: "Dev One",
        email: "dev@zosma.ai",
      });
      expect(on).toEqual({ gated: true, callerEntity: "dev one", isAdmin: false });
      const admin = await viewerScope(fakeDb([{ key: "accessControl.enabled", value: true }]) as never, {
        entity: "arjun",
        email: "arjun@zosma.ai",
      });
      expect(admin.isAdmin).toBe(true);
      const off = await viewerScope(fakeDb([{ key: "accessControl.enabled", value: false }]) as never, {
        entity: "arjun",
        email: "arjun@zosma.ai",
      });
      expect(off.gated).toBe(false);
    } finally {
      delete process.env.KOSHA_ADMIN_EMAILS;
    }
  });

  it("keeps the flag off when the settings table is missing (pre-migration DB)", async () => {
    const scope = await viewerScope(fakeDb("throw") as never, { entity: "arjun", email: "arjun@zosma.ai" });
    expect(scope.gated).toBe(false);
  });
});
```

Note: `normalizeName("Dev One")` collapses whitespace to a single space (`"dev one"`), not a dash.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web && npx vitest run src/lib/access.test.ts`
Expected: FAIL — cannot resolve `./access`.

- [ ] **Step 3: Implement**

Create `web/src/lib/access.ts`:

```ts
import { strictIsAdmin, type ViewerScope } from "@kosha/access";
import type { Db } from "@kosha/db";
import { normalizeName } from "@kosha/entities";
import { getSettings } from "@kosha/settings";

/**
 * Resolve a caller's governance scope: the accessControl flag (DB settings
 * row, off when the table is missing) + the STRICT admin check (unset list =
 * no admins). Never web/src/lib/admin.ts isAdmin — that one is fail-open.
 */
export async function viewerScope(
  db: Pick<Db, "query">,
  user: { entity: string; email?: string },
): Promise<ViewerScope> {
  let enabled = false;
  try {
    const settings = await getSettings(db);
    enabled = settings.accessControl === true;
  } catch {
    // settings table missing (pre-migration DB): flag stays off
  }
  return {
    gated: enabled,
    callerEntity: normalizeName(user.entity),
    isAdmin: strictIsAdmin(user.email, process.env.KOSHA_ADMIN_EMAILS ?? ""),
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web && npx vitest run src/lib/access.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/access.ts web/src/lib/access.test.ts
git commit -m "feat(web): viewer scope resolution"
```

---

### Task 6: Wire MCP tools

**Files:**
- Modify: `web/src/lib/mcp-tools.ts` (recall handler ~line 68-77, profile handler ~line 155-163, imports)

- [ ] **Step 1: Implement**

Add the import:

```ts
import { viewerScope } from "./access";
```

Recall handler — replace:

```ts
        callerOf(ctx); // auth only: recall spans the whole kosha, the caller is not a filter.
        // Config and DB failures are recall failures too: degrade, never fail the task.
        return text(
          await safeRecall(async () => {
            const { db, embed, rerank, recallMinScore, recallWeights } = await runtimeDeps();
            return recall({ db, embed, rerank, minScore: recallMinScore, weights: recallWeights }, args);
          }),
        );
```

with:

```ts
        const caller = callerOf(ctx); // auth + governance scope: restricted entities stay hidden from members.
        // Config and DB failures are recall failures too: degrade, never fail the task.
        return text(
          await safeRecall(async () => {
            const { db, embed, rerank, recallMinScore, recallWeights } = await runtimeDeps();
            const scope = await viewerScope(db, caller);
            return recall({ db, embed, rerank, minScore: recallMinScore, weights: recallWeights }, { ...args, scope });
          }),
        );
```

Profile handler — replace:

```ts
        callerOf(ctx);
        const { db } = koshaDeps();
        return text(formatProfile(await profile({ db }, args)));
```

with:

```ts
        const caller = callerOf(ctx);
        const { db } = koshaDeps();
        const scope = await viewerScope(db, caller);
        return text(formatProfile(await profile({ db }, { ...args, scope })));
```

- [ ] **Step 2: Verify**

Run: `npm run typecheck`
Expected: PASS. (Handler wiring follows the repo convention of testing libs, not handlers; the gating itself is unit-tested in Tasks 3-5.)

- [ ] **Step 3: Commit**

```bash
git add web/src/lib/mcp-tools.ts
git commit -m "feat(mcp): pass viewer scope to recall/profile"
```

---

### Task 7: Wire REST routes

**Files:**
- Modify: `web/src/app/api/recall/route.ts`
- Modify: `web/src/app/api/profile/route.ts`
- Modify: `web/src/app/api/graph/route.ts`

- [ ] **Step 1: recall + profile routes**

In `web/src/app/api/recall/route.ts` add `import { viewerScope } from "@/lib/access";` and pass the scope:

```ts
    const input = parseRecall(new URL(request.url));
    const { db, embed, rerank, recallMinScore, recallWeights } = await runtimeDeps();
    const scope = await viewerScope(db, caller);
    const results = await recall(
      { db, embed, rerank, minScore: recallMinScore, weights: recallWeights },
      {
        query: input.query,
        entity: input.entity,
        category: input.category,
        kind: input.kind,
        since: input.since,
        limit: input.limit,
        rerank: input.rerank,
        scope,
      },
    );
```

In `web/src/app/api/profile/route.ts` add the same import and replace the final return:

```ts
    const { db } = koshaDeps();
    return json(await profile({ db }, { entity, category, scope: await viewerScope(db, caller) }));
```

- [ ] **Step 2: graph route**

In `web/src/app/api/graph/route.ts`: add imports `import { visibilityClause } from "@kosha/access";` and `import { viewerScope } from "@/lib/access";`. Replace the block from `if (!(await getUser(...)))` through the `memories` query with:

```ts
export async function GET(request: Request) {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  try {
    const query = parseGraphQuery(new URL(request.url).searchParams);
    const { db } = koshaDeps();
    const scope = await viewerScope(db, user);
    const entVis = visibilityClause(scope, "e", 2);
    const memVis = visibilityClause(scope, "e", 4);
    // Redacted originals (superseded by a [redacted] tombstone) never reach the
    // dashboard, even with active=0 (spec §E3). The filter sits OUTSIDE the
    // status OR — `($2 = false OR status AND NOT EXISTS)` would leak, because
    // OR binds looser than AND. Its placeholder shifts right when the
    // visibility params occupy $4/$5 — pg rejects param-count mismatch.
    const redactionSlot = 4 + memVis.params.length;
    const redactionFilter = query.activeOnly
      ? ""
      : ` AND NOT EXISTS (SELECT 1 FROM memories s WHERE s.id = m.superseded_by AND s.content = $${redactionSlot})`;
    const graphSql = `
      SELECT id, entity_id, category, content, status, superseded_by,
             provenance->>'session_id' AS session_id, provenance->>'machine' AS machine,
             provenance->>'cwd' AS cwd, provenance->>'model' AS model, provenance->>'by' AS by,
             created_at
      FROM (
        SELECT m.*, row_number() OVER (PARTITION BY m.entity_id ORDER BY m.created_at DESC) AS rn
          FROM memories m JOIN entities e ON e.id = m.entity_id
         WHERE ($1::uuid[] IS NULL OR m.entity_id = ANY($1::uuid[]))
           AND ($2::boolean = false OR m.status = 'active')${redactionFilter}${memVis.sql ? ` AND ${memVis.sql}` : ""}
      ) ranked
      WHERE rn <= $3
      ORDER BY created_at`;
    const entities = await db.query(
      `SELECT e.id, e.kind, e.name FROM entities e
        WHERE ($1::uuid[] IS NULL OR e.id = ANY($1::uuid[]))${entVis.sql ? ` AND ${entVis.sql}` : ""}
        ORDER BY e.name`,
      [query.entities, ...entVis.params],
    );
    const memories = await db.query(graphSql, [
      query.entities,
      query.activeOnly,
      perEntityCap(query.limit, entities.length),
      ...memVis.params,
      // The redaction param exists only with the redaction filter.
      ...(query.activeOnly ? [] : [REDACTED_MARKER]),
    ]);
```

Keep the existing edges query and return statement unchanged. Note the two precedence fixes vs. the original: the entities WHERE is parenthesized (an appended `AND` must not bind looser than the OR), and memories now joins `entities e` for the alias.

- [ ] **Step 3: Verify + graph-route test**

Run: `npm run typecheck`
Expected: PASS.

Add a gated graph-route test to `web/src/app/api/graph/routes.test.ts` (extend the existing file). Mock `@/lib/access` to return `{ gated: true, callerEntity: "dev-1", isAdmin: false }`, then assert the placeholder shift: `s.content = $6` and `memoriesParams.slice(3)` ends with `["dev-1", false, "[redacted]"]`. Adapt to the file's existing mock/fake patterns.

- [ ] **Step 4: Commit**

```bash
git add web/src/app/api/recall/route.ts web/src/app/api/profile/route.ts web/src/app/api/graph/route.ts web/src/app/api/graph/routes.test.ts
git commit -m "feat(api): gate recall/profile/graph routes behind viewer scope"
```

---

### Task 8: Gate dashboard pages + curation chains

**Files:**
- Modify: `web/src/lib/curation.ts`
- Modify: `web/src/app/graph/page.tsx`
- Modify: `web/src/app/profile/[entity]/page.tsx`
- Test: `web/src/lib/curation.test.ts`

- [ ] **Step 1: Write the failing test**

In `web/src/lib/curation.test.ts` (existing file — extend its describe block), add. The file's `fakePool(rowsFor)` records plain SQL strings in `calls`; this test needs `{ sql, params }`, so use a local fake:

```ts
import { REDACTED_MARKER } from "@kosha/redact"; // add if not already imported

  it("hides superseded chains from restricted entities when gated", async () => {
    const calls: { sql: string; params?: unknown[] }[] = [];
    const pool = {
      query: async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params });
        return { rows: [] };
      },
    } as never;
    await curationStats(pool, { gated: true, callerEntity: "dev-1", isAdmin: false });
    const chains = calls.find((c) => c.sql.includes("superseded_by"))!;
    expect(chains.sql).toContain("JOIN entities em ON em.id = m.entity_id");
    expect(chains.sql).toContain("em.visibility = 'public' OR em.name = $2 OR $3::boolean");
    expect(chains.params).toEqual([REDACTED_MARKER, "dev-1", false]);
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web && npx vitest run src/lib/curation.test.ts`
Expected: FAIL (no scope param, no join/predicate).

- [ ] **Step 3: Implement curation.ts**

Change the signature and the chains query (orphans + sources are counts — deliberately ungated):

```ts
import { visibilityClause, type ViewerScope } from "@kosha/access";
// ...
export async function curationStats(pool: Pick<pg.Pool, "query">, scope?: ViewerScope) {
  const vis = visibilityClause(scope, "em", 2);
  const [chains, orphans, sources] = await Promise.all([
    pool.query<SupersededRow>(
      `SELECT m.id, m.content, m.superseded_by, s.status AS successor_status
         FROM memories m
         JOIN entities em ON em.id = m.entity_id
         LEFT JOIN memories s ON s.id = m.superseded_by
        WHERE m.status = 'superseded'
          AND (s.content IS NULL OR s.content <> $1)${vis.sql ? ` AND ${vis.sql}` : ""}
        ORDER BY m.created_at DESC`,
      [REDACTED_MARKER, ...vis.params],
    ),
    // orphans + sources queries unchanged
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web && npx vitest run src/lib/curation.test.ts`
Expected: PASS.

- [ ] **Step 5: Wire graph/page.tsx**

Add imports `import { visibilityClause } from "@kosha/access";`, `import { koshaDeps } from "@/lib/kosha";`, `import { viewerScope } from "@/lib/access";`. After `const pool = getPool();` add:

```ts
  // Governance scope from the wrapped Db (getPool() is a raw pg.Pool; its
  // query() returns QueryResult, not rows — getSettings needs the wrapper).
  const scope = await viewerScope(koshaDeps().db, user);
  const recentVis = visibilityClause(scope, "e", 1);
```

In the `Promise.all`, change the `recent` query to append the clause and pass params:

```ts
    pool.query<Recent>(
      `SELECT m.id, m.category, m.content, e.name AS entity, m.created_at::text AS created_at
         FROM memories m JOIN entities e ON e.id = m.entity_id
        WHERE m.status = 'active'${recentVis.sql ? ` AND ${recentVis.sql}` : ""}
        ORDER BY m.created_at DESC
        LIMIT 7`,
      recentVis.params,
    ),
```

(Keep the existing LIMIT value the file already uses — shown as 7 above; do not change it.) And change `curationStats(getPool())` to `curationStats(getPool(), scope)`. The totals/entities/activity queries are counts — leave untouched.

- [ ] **Step 6: Wire profile/[entity]/page.tsx**

Add `import { viewerScope } from "@/lib/access";` and resolve the scope where the page calls `profile(...)`:

```ts
  const { db } = koshaDeps(); // if the page already destructures db this way, reuse it
  const scope = await viewerScope(db, user);
  const result = await profile({ db }, { entity, scope });
```

A restricted entity queried by a non-admin member yields zero rows — the page renders an empty profile. That is intended (no leak, no extra error path).

- [ ] **Step 7: Verify + commit**

Run: `cd web && npx vitest run src/lib/curation.test.ts && npm run typecheck` (from repo root for typecheck)
Expected: PASS.

```bash
git add web/src/lib/curation.ts web/src/lib/curation.test.ts web/src/app/graph/page.tsx "web/src/app/profile/[entity]/page.tsx"
git commit -m "feat(web): gate overview + profile pages and curation chains"
```

---

### Task 9: Admin toggles

**Files:**
- Modify: `web/src/lib/directory.ts` (add `setVisibility`)
- Modify: `web/src/app/api/directory/route.ts` (PATCH accepts visibility)
- Modify: `web/src/app/users/page.tsx` (select visibility, pass admin)
- Modify: `web/src/components/users-admin.tsx` (Access column)
- Modify: `web/src/app/api/settings/route.ts` (strict-admin gate for accessControl)
- Modify: `web/src/components/settings-form.tsx` (enable switch)
- Test: `web/src/lib/directory.test.ts`

- [ ] **Step 1: Write the failing test**

In `web/src/lib/directory.test.ts` (extend existing describe; follow the file's fake-pool pattern):

```ts
  it("upserts visibility, preserving bio on conflict", async () => {
    const { pool, calls } = fakePool(); // destructure — fakePool returns { pool, calls }
    await setVisibility(pool, "arjun", "restricted", "human");
    const call = calls[0];
    expect(call.sql).toContain("ON CONFLICT (name) DO UPDATE SET visibility = EXCLUDED.visibility");
    expect(call.params).toEqual(["arjun", "restricted", "human"]);
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd web && npx vitest run src/lib/directory.test.ts`
Expected: FAIL — `setVisibility` not exported.

- [ ] **Step 3: Implement setVisibility + route**

In `web/src/lib/directory.ts`:

```ts
export const VISIBILITIES = ["public", "restricted"] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/** Upsert, mirroring setBio: a first-time introducer without an entities row
 *  still gets visibility. DO UPDATE touches visibility only — bio is kept. */
export async function setVisibility(pool: Pool, entity: string, visibility: Visibility, kind: EntityKind = "human") {
  await pool.query(
    `INSERT INTO entities (kind, name, visibility) VALUES ($3, $1, $2)
     ON CONFLICT (name) DO UPDATE SET visibility = EXCLUDED.visibility`,
    [entity, visibility, kind],
  );
}
```

In `web/src/app/api/directory/route.ts`: import `strictIsAdmin` from `@kosha/access` and `VISIBILITIES, setVisibility, type Visibility` from `@/lib/directory`. Restructure PATCH (user fetched once, kind computed once):

```ts
export async function PATCH(request: Request) {
  const user = await getUser(await headers());
  if (!user) return json({ error: "not signed in" }, 401);
  try {
    const body = (await request.json()) as Record<string, unknown>;
    if (body === null || typeof body !== "object" || Array.isArray(body)) throw new BadInput("body must be a JSON object");
    const entity = normalizeName(str(body.entity, "entity", 200));
    if (!entity) throw new BadInput("entity is required");
    const kind = entityKind(entity, koshaDeps().cfg.agentNames);
    if (body.visibility !== undefined) {
      // Governance toggle: STRICT admin gate — not the fail-open isAdmin.
      if (!strictIsAdmin(user.email, process.env.KOSHA_ADMIN_EMAILS ?? "")) {
        return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
      }
      if (typeof body.visibility !== "string" || !VISIBILITIES.includes(body.visibility as Visibility)) {
        throw new BadInput("visibility must be public or restricted");
      }
      await setVisibility(getPool(), entity, body.visibility as Visibility, kind);
      return json({ entity, visibility: body.visibility });
    }
    const bio = parseBio(body); // guards non-object bodies (400, not TypeError)
    await setBio(getPool(), entity, bio, kind);
    return json({ entity, bio });
  } catch (error) {
    return errorResponse(error);
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd web && npx vitest run src/lib/directory.test.ts`
Expected: PASS.

- [ ] **Step 5: People page + UsersAdmin toggle**

In `web/src/app/users/page.tsx`: add `e.visibility` to the SELECT and its row type; compute and pass the strict admin flag:

```ts
import { strictIsAdmin } from "@kosha/access";
// ...
  const { rows } = await getPool().query<{ id: string; name: string; email: string; entity: string; bio: string | null; visibility: string | null }>(
    `SELECT u.id, u.name, u.email, u.entity, e.bio, e.visibility, u."createdAt" AS "createdAt"
     FROM "user" u LEFT JOIN entities e ON e.name = lower(regexp_replace(btrim(u.entity), '\\s+', ' ', 'g'))
     ORDER BY u."createdAt"`,
  );
// ...
      <UsersAdmin initial={rows} me={user.id} admin={strictIsAdmin(user.email, process.env.KOSHA_ADMIN_EMAILS ?? "")} />
```

In `web/src/components/users-admin.tsx`: add `visibility?: string | null` to `UserRow`; prop `admin?: boolean`; add a `setVisibility` action mirroring `saveBio`:

```tsx
  async function setVisibility(user: UserRow, visibility: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/directory", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ entity: user.entity, visibility }),
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? `visibility save failed: ${response.status}`);
      setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, visibility } : u)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }
```

Add an `Access` header cell (only when `admin`) between Bio and the action column, and a matching row cell with a select:

```tsx
            {admin ? <TableHead>Access</TableHead> : null}
// row:
              {admin ? (
                <TableCell>
                  <select
                    aria-label={`Access for ${user.name}`}
                    className="h-8 rounded-md border border-input bg-transparent px-2 text-[13px]"
                    value={user.visibility ?? "public"}
                    disabled={busy}
                    onChange={(e) => setVisibility(user, e.target.value)}
                  >
                    <option value="public">public</option>
                    <option value="restricted">restricted</option>
                  </select>
                </TableCell>
              ) : null}
```

Note: agent entities don't appear on the People page (it lists `user` rows); they can be toggled through the same `PATCH /api/directory` endpoint (e.g. via CLI/psql). The UI toggle covers humans — the governance need in the spec's example.

- [ ] **Step 6: Settings enable switch**

In `web/src/app/api/settings/route.ts`: import `strictIsAdmin` from `@kosha/access`; in PUT, after `parseSettingsInput`, add the strict gate for the governance key (the existing fail-open `isAdmin` check stays for all other keys):

```ts
    const patch = parseSettingsInput(await request.json());
    if ("accessControl" in patch && !strictIsAdmin(user.email, process.env.KOSHA_ADMIN_EMAILS ?? "")) {
      return json({ error: "admin required (KOSHA_ADMIN_EMAILS)" }, 403);
    }
```

In GET's `defaults`, add `accessControl: false,` (env default is always off; DB row wins).

In `web/src/components/settings-form.tsx`: add `accessControl: boolean` to `Defaults`, `access: "default" | "on"` to `Form` (initial `"default"`); in the load effect set `access: body.settings?.accessControl === true ? "on" : "default"`; in `save()` add the key ONLY when the form value differs from the loaded value — track `loadedAccess` (`"default" | "on"`) alongside `form` in the load effect, then `if (form.access !== loadedAccess) patch.accessControl = form.access === "default" ? null : true;` — so an unchanged save (even changing only recallMinScore) never trips the strict gate. Add a Field after the Rerank field:

```tsx
      <Field>
        <FieldLabel>Entity read governance (requires KOSHA_ADMIN_EMAILS to toggle)</FieldLabel>
        <select
          aria-label="Entity read governance"
          className="h-8 rounded-md border border-input bg-transparent px-2 text-[13px]"
          value={form.access}
          onChange={(e) => setForm({ ...form, access: e.target.value as Form["access"] })}
        >
          <option value="default">off (default)</option>
          <option value="on">on</option>
        </select>
      </Field>
```

- [ ] **Step 7: Verify + commit**

Run: `cd web && npx vitest run src/lib/directory.test.ts && cd .. && npm run typecheck`
Expected: PASS.

Add a settings-route strict-gate test to `web/src/app/api/settings/routes.test.ts` (extend the existing file): with `KOSHA_ADMIN_EMAILS` unset, `PUT` with `accessControl: true` returns 403; with it set and matching the user, returns 200. Also add `"accessControl"` to the mock's `SETTING_KEYS` array.

```bash
git add web/src/lib/directory.ts web/src/lib/directory.test.ts web/src/app/api/directory/route.ts web/src/app/users/page.tsx web/src/components/users-admin.tsx web/src/app/api/settings/route.ts web/src/components/settings-form.tsx web/src/app/api/settings/routes.test.ts
git commit -m "feat(admin): entity visibility toggle + access control switch"
```

---

### Task 10: Docs + full verification

**Files:**
- Modify: `docs/users.md`
- Modify: `AGENTS.md`

- [ ] **Step 1: docs/users.md**

Append a section:

```markdown
## Access control

By default every signed-in member sees every entity's memory. An admin can
turn on entity-level read governance from **Settings → Entity read
governance** (requires `KOSHA_ADMIN_EMAILS` to be set; an unset list means no
admins at all).

When it is on:

- Members see their own entity's memory plus all entities marked `public`.
- Entities marked `restricted` (toggle on the **People** page, admin only) are
  hidden from everyone except admins — recall results, profiles, the graph,
  and the overview page. Agents don't appear on the People page; toggle them
  with `PATCH /api/directory` (e.g. via CLI/psql).
- Admins (emails in `KOSHA_ADMIN_EMAILS`) see everything. Agents inherit the
  signer's admin status via their token's email.
- Writes are unaffected: anyone may still `remember` to any entity; `by` on
  the provenance is the audit trail.

Rollout: set `KOSHA_ADMIN_EMAILS` in prod first, deploy (flag off = zero
behavior change), enable from the dashboard, then mark sensitive entities
restricted.
```

- [ ] **Step 2: AGENTS.md invariant note**

In the `## Invariants (do not break)` list, add after the supersession bullet:

```markdown
- **Reads are governed when enabled.** With the `accessControl` settings row
  on, members see their own entity + `public` entities only; admins
  (`KOSHA_ADMIN_EMAILS`, strict — unset means no admins) see everything. The
  write invariant above is unchanged.
```

- [ ] **Step 3: Full verification**

Run: `npm test && npm run typecheck` (repo root — runs both workspaces)
Expected: all tests PASS, typecheck clean.

- [ ] **Step 4: Commit**

```bash
git add docs/users.md AGENTS.md
git commit -m "docs: entity read governance"
```

---

## Rollout (after merge)

0. Set `KOSHA_ADMIN_EMAILS` in prod env (step 0 of the spec — strict gate depends on it).
1. Deploy: flag row absent → off → byte-for-byte today's behavior.
2. Enable from dashboard (Settings), then mark your + managers' entities restricted on People.
3. Later option C (org hierarchy) only pre-selects which entities get the flag; nothing here changes.
