# kosha live memory Implementation Plan (spec steps 1–4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make kosha memory live in both harnesses: auto-injected recall, per-turn capture, directory + introduce, and a seeded proof that pi and claude actually use it.

**Architecture:** `connectors/sync.mjs` becomes the single HTTP client for both harnesses (new commands: recall/capture/directory/introduce). Server grows four API surfaces (whoami, capture, directory GET + self PATCH) behind one auth helper that accepts the existing upload token plus cookies/device-bearer. pi injects via a custom message at `before_agent_start`; claude injects via a `UserPromptSubmit` hook. Capture pipeline: distill → validate (drop on failure) → remember.

**Tech Stack:** TypeScript (core + Next.js web), Node ESM scripts, bash hooks, vitest, psql for teardown.

**Spec:** `docs/superpowers/specs/2026-12-17-kosha-live-memory-design.md`. Step 5 (distribution/release) is deliberately NOT in this plan — it happens after proof passes.

**Not in scope (named, skipped):** renaming the `KOSHA_UPLOAD_TOKEN` env var (documented contract, churn without benefit); a dedicated admin role for the directory PATCH route (matches the existing users-page trust level: any signed-in user); embedding model changes; backfill changes beyond reusing its patterns.

## Global Constraints

- Fail-open everywhere a harness is touched: recall failure injects nothing, capture failure is invisible, hooks always exit 0. (Spec §Failure contract.)
- Capture validate failure **drops** candidates (never stores them); a validator outage stores nothing. (Spec §capture pipeline.)
- No deletes: teardown and corrections use `status='superseded'`. (Repo invariant.)
- Model ids never assumed; recall rerank is skipped on hook-injected paths (`rerank=0`).
- Token rename: `ALTER ... RENAME` must precede `CREATE TABLE IF NOT EXISTS` in schema.sql, or existing installs 401 every token. (Review finding.)
- Tests: root `npm test` (vitest `tests/**` + web), root `npm run typecheck` (tsc + web), pi extension `cd connectors/pi && npx tsc --noEmit`.

---

### Task 1: Schema — agent_tokens rename + entities.bio

**Files:**
- Modify: `src/schema.sql`
- Modify: `web/src/lib/upload-token.ts`
- Modify: `tests/migrate.test.ts`
- Modify: `web/src/lib/upload-token.test.ts` (SQL string assertions only)
- Modify: `web/src/components/setup-panel.tsx` (labels)
- Modify: `connectors/pi/install.sh` (prompt text)

- [ ] **Step 1: Write the failing schema tests**

Add to `tests/migrate.test.ts` inside `describe("schemaSql", ...)`:

```ts
  it("renames upload_tokens to agent_tokens before creating it", () => {
    const sql = schemaSql(768);
    expect(sql).toContain("ALTER TABLE IF EXISTS upload_tokens RENAME TO agent_tokens");
    expect(sql).toContain("ALTER INDEX IF EXISTS upload_tokens_user RENAME TO agent_tokens_user");
    const renameAt = sql.indexOf("ALTER TABLE IF EXISTS upload_tokens RENAME TO agent_tokens");
    const createAt = sql.indexOf("CREATE TABLE IF NOT EXISTS agent_tokens");
    expect(renameAt).toBeGreaterThan(-1);
    expect(createAt).toBeGreaterThan(renameAt);
    expect(sql).toContain("ALTER TABLE IF EXISTS entities ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT ''");
    expect(sql).not.toContain("CREATE TABLE IF NOT EXISTS upload_tokens");
  });
```

Run: `npx vitest run tests/migrate.test.ts`
Expected: FAIL — `sql.indexOf(...)` is -1 / rename assertions fail.

- [ ] **Step 2: Edit schema.sql**

Insert at the very top of `src/schema.sql` (before `CREATE EXTENSION`):

```sql
-- Migration: upload_tokens -> agent_tokens (live memory spec 2026-12-17).
-- ALTER must precede the CREATE TABLE IF NOT EXISTS below: the create never
-- renames, so an existing install would keep the old table and 401 every token.
ALTER TABLE IF EXISTS upload_tokens RENAME TO agent_tokens;
ALTER INDEX IF EXISTS upload_tokens_user RENAME TO agent_tokens_user;
ALTER TABLE IF EXISTS entities ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT '';
```

Then in the same file:
- entities table: add `bio text NOT NULL DEFAULT '',` after the `kind` line in `CREATE TABLE IF NOT EXISTS entities`.
- Rename the token table block: comment `-- Agent API tokens ...`, `CREATE TABLE IF NOT EXISTS agent_tokens (`, index `CREATE INDEX IF NOT EXISTS agent_tokens_user ON agent_tokens (user_id);`.

- [ ] **Step 3: Update upload-token.ts SQL references**

In `web/src/lib/upload-token.ts`, replace every `upload_tokens` with `agent_tokens` in the four SQL strings (`issueUploadToken`, `rotateUploadToken`, `resolveUploadToken`, and the revoke query if present). Keep function names and the `KOSHA_UPLOAD_TOKEN` env var unchanged.

Run: `npx vitest run tests/migrate.test.ts`
Expected: PASS.

- [ ] **Step 4: Fix upload-token.test.ts + labels**

In `web/src/lib/upload-token.test.ts`, update SQL-string expectations (`INSERT INTO upload_tokens` → `agent_tokens`, same for any other `upload_tokens` occurrence). Run: `npm test -w web` → expect PASS (if a failure is about something other than the table name, stop and investigate before continuing).

Labels: in `web/src/components/setup-panel.tsx` change "Generate upload token" → "Generate agent token", "Generates an upload token." → "Generates an agent token.", `<your-upload-token>` → `<your-agent-token>`. In `connectors/pi/install.sh` change the prompt `"kosha upload token:"` → `"kosha agent token:"`.

- [ ] **Step 5: Full check + commit**

Run: `npm test && npm run typecheck`
Expected: all PASS.

```bash
git add src/schema.sql web/src/lib/upload-token.ts web/src/lib/upload-token.test.ts tests/migrate.test.ts web/src/components/setup-panel.tsx connectors/pi/install.sh
git commit -m "schema: rename upload_tokens to agent_tokens, add entities.bio"
```

---

### Task 2: Recall core — kind / since / rerank opt-out

**Files:**
- Modify: `src/recall.ts`
- Modify: `tests/recall.test.ts`

- [ ] **Step 1: Write failing tests**

Append to `tests/recall.test.ts` (follow the file's existing fake-db harness; if it builds SQL-capturing fakes, assert on captured SQL; otherwise assert via a fake `query` that records `(sql, params)`):

```ts
describe("recall filters", () => {
  it("filters by entity kind on both searches", async () => {
    const { deps, calls } = fakeRecallDeps();
    await recall(deps, { query: "books", kind: "human" });
    expect(calls.length).toBeGreaterThanOrEqual(2); // hybrid + fts
    for (const [sql, params] of calls) {
      expect(sql).toContain("e.kind");
      expect(params).toContain("human");
    }
  });

  it("filters by since as timestamptz", async () => {
    const { deps, calls } = fakeRecallDeps();
    await recall(deps, { query: "books", since: "2026-01-01" });
    expect(calls.some(([sql, params]) => sql.includes("created_at >=") && params.includes("2026-01-01"))).toBe(true);
  });

  it("skips the reranker when rerank is false", async () => {
    let reranked = 0;
    const deps = { ...fakeRecallDeps().deps, rerank: async (hits: { id: string }[]) => { reranked += 1; return hits; } };
    await recall(deps, { query: "books", rerank: false });
    expect(reranked).toBe(0);
    await recall(deps, { query: "books" });
    expect(reranked).toBe(1);
  });
});
```

Adapt `fakeRecallDeps` to whatever helper the file already uses (if none exists, build one: `{ db: fakeDbRecording(sql, params), embed: { embed: async () => new Array(768).fill(0.1) }, rerank: async (h) => h }` — matching the existing test file's fakes).

Run: `npx vitest run tests/recall.test.ts`
Expected: FAIL — kind/since filters absent; rerank=false still calls the reranker.

- [ ] **Step 2: Implement in src/recall.ts**

Replace the `RecallInput` interface:

```ts
export interface RecallInput {
  query: string;
  entity?: string;
  category?: Category;
  kind?: EntityKind;
  since?: string;
  limit?: number;
  rerank?: boolean;
}
```

Add `import type { EntityKind } from "./entities";` next to the `RememberInput` import.

Replace `filterClause` (keep the call sites' parameter order — update both call sites to pass the input object):

```ts
function filterClause(startIndex: number, input: Pick<RecallInput, "entity" | "category" | "kind" | "since">) {
  const parts = ["m.status = 'active'"];
  const params: unknown[] = [];
  let index = startIndex;
  if (input.entity) {
    params.push(input.entity);
    parts.push(`e.name = $${index++}`);
  }
  if (input.category) {
    params.push(input.category);
    parts.push(`m.category = $${index++}`);
  }
  if (input.kind) {
    params.push(input.kind);
    parts.push(`e.kind = $${index++}`);
  }
  if (input.since) {
    params.push(input.since);
    parts.push(`m.created_at >= $${index++}::timestamptz`);
  }
  return { sql: parts.join(" AND "), params };
}
```

Update both call sites from `filterClause(2, input.entity, input.category)` to `filterClause(2, input)`.

Gate the rerank (replace the existing `if (!deps.rerank || hits.length === 0)` line):

```ts
  if (input.rerank === false || !deps.rerank || hits.length === 0) return hits.slice(0, limit);
```

- [ ] **Step 3: Verify + commit**

Run: `npx vitest run tests/recall.test.ts && npm test && npm run typecheck`
Expected: PASS.

```bash
git add src/recall.ts tests/recall.test.ts
git commit -m "recall: kind/since filters, rerank opt-out for hook paths"
```

---

### Task 3: Agent auth helper

**Files:**
- Create: `web/src/lib/agent-auth.ts`
- Create: `web/src/lib/agent-auth.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { requireAgent } from "./agent-auth";

describe("requireAgent", () => {
  it("prefers the cookie/device session over a bearer token", async () => {
    const headers = new Headers({ authorization: "Bearer t" });
    const caller = await requireAgent(headers, {
      getUser: async () => ({ entity: "session-user", email: "s@x" }) as never,
      resolve: async () => ({ entity: "token-user", email: "t@x" }),
    });
    expect(caller).toMatchObject({ entity: "session-user", viaToken: false });
  });

  it("falls back to the agent token", async () => {
    const headers = new Headers({ authorization: "Bearer t" });
    const caller = await requireAgent(headers, {
      getUser: async () => null,
      resolve: async () => ({ entity: "token-user", email: "t@x" }),
    });
    expect(caller).toMatchObject({ entity: "token-user", viaToken: true });
  });

  it("returns null with neither session nor valid token", async () => {
    expect(await requireAgent(new Headers(), { getUser: async () => null, resolve: async () => null })).toBeNull();
    expect(await requireAgent(new Headers({ authorization: "Bearer t" }), { getUser: async () => null, resolve: async () => null })).toBeNull();
  });
});
```

Run: `npx vitest run --dir web src/lib/agent-auth.test.ts` (or `npm test -w web`)
Expected: FAIL — module does not exist.

- [ ] **Step 2: Implement**

```ts
import { getPool } from "./pool";
import { getUser } from "./session";
import { resolveUploadToken } from "./upload-token";

export interface AgentCaller {
  entity: string;
  email: string;
  viaToken: boolean;
}

interface RequireAgentDeps {
  getUser: (headers: Headers) => Promise<{ entity: string; email: string } | null>;
  resolve: (token: string) => Promise<{ entity: string; email: string } | null>;
}

/** Cookie/device-bearer session first, then the kosha agent token. */
export async function requireAgent(headers: Headers, deps?: Partial<RequireAgentDeps>): Promise<AgentCaller | null> {
  const getUserFn = deps?.getUser ?? ((h: Headers) => getUser(h) as never);
  const resolveFn = deps?.resolve ?? ((token: string) => resolveUploadToken(getPool(), token));
  const user = await getUserFn(headers);
  if (user) return { entity: user.entity, email: user.email, viaToken: false };
  const header = headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;
  const owner = await resolveFn(token);
  if (!owner) return null;
  return { entity: owner.entity, email: owner.email, viaToken: true };
}
```

Note: the `getUser` cast matches `web/src/lib/session.ts`'s existing typing style; if `npm run typecheck -w web` complains, mirror exactly how `session.test.ts` types its fakes.

Run: `npm test -w web && npm run typecheck`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add web/src/lib/agent-auth.ts web/src/lib/agent-auth.test.ts
git commit -m "web: requireAgent — session first, agent token fallback"
```

---

### Task 4: Route surface — auth swap, whoami, extended recall params, MCP mirror

**Files:**
- Modify: `web/src/lib/validate.ts` (parseRecall)
- Modify: `web/src/lib/validate.test.ts`
- Modify: `web/src/app/api/recall/route.ts`
- Modify: `web/src/app/api/remember/route.ts`
- Modify: `web/src/app/api/profile/route.ts`
- Create: `web/src/app/api/whoami/route.ts`
- Modify: `web/src/lib/mcp-tools.ts` (recall schema)

- [ ] **Step 1: Write failing validate tests**

Append to `web/src/lib/validate.test.ts`:

```ts
describe("parseRecall extensions", () => {
  const base = (qs: string) => new URL(`https://x/api/recall?q=books&${qs}`);
  it("defaults rerank on, limit 10", () => {
    const p = parseRecall(base(""));
    expect(p.rerank).toBe(true);
    expect(p.limit).toBe(10);
  });
  it("parses kind and rerank=0", () => {
    const p = parseRecall(base("kind=human&rerank=0&limit=3"));
    expect(p.kind).toBe("human");
    expect(p.rerank).toBe(false);
    expect(p.limit).toBe(3);
  });
  it("accepts an ISO since, rejects garbage", () => {
    expect(parseRecall(base("since=2026-01-01")).since).toBe("2026-01-01");
    expect(() => parseRecall(base("since=not-a-date"))).toThrow(BadInput);
  });
  it("ignores an unknown kind", () => {
    expect(parseRecall(base("kind=robot")).kind).toBeUndefined();
  });
});
```

Run: `npm test -w web`
Expected: FAIL — parseRecall returns no kind/since/rerank.

- [ ] **Step 2: Rewrite parseRecall in validate.ts**

```ts
export function parseRecall(
  url: URL,
): { query: string; entity?: string; category?: Category; kind?: EntityKind; since?: string; limit: number; rerank: boolean } {
  const query = (url.searchParams.get("q") ?? "").trim();
  if (!query) throw new BadInput("q is required");
  const rawLimit = Number(url.searchParams.get("limit") ?? 10);
  const limit = Math.min(50, Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 10));
  const entity = url.searchParams.get("entity")?.trim() || undefined;
  const rawCategory = url.searchParams.get("category");
  const category = rawCategory && CATEGORIES.includes(rawCategory as Category) ? (rawCategory as Category) : undefined;
  const rawKind = url.searchParams.get("kind");
  const kind = rawKind === "human" || rawKind === "agent" ? rawKind : undefined;
  const since = url.searchParams.get("since")?.trim() || undefined;
  if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new BadInput("since must be an ISO date (YYYY-MM-DD)");
  const rawRerank = url.searchParams.get("rerank");
  const rerank = !(rawRerank === "0" || rawRerank === "false");
  return { query, entity, category, kind, since, limit, rerank };
}
```

Add `import type { EntityKind } from "@kosha/entities";` at the top of validate.ts (same workspace-path style as the existing `@kosha/types` import).

Run: `npm test -w web` → PASS for parseRecall tests.

- [ ] **Step 3: Swap routes to requireAgent + add whoami**

`web/src/app/api/recall/route.ts` (full replacement):

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { requireAgent } from "@/lib/agent-auth";
import { parseRecall } from "@/lib/validate";
import { recall } from "@kosha/recall";

export async function GET(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const { query, entity, category, kind, since, limit, rerank } = parseRecall(new URL(request.url));
    const { db, embed, rerank: reranker } = koshaDeps();
    return json({
      results: await recall({ db, embed, rerank: rerank ? reranker : undefined }, { query, entity, category, kind, since, limit }),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
```

`web/src/app/api/remember/route.ts` (full replacement):

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { koshaDeps } from "@/lib/kosha";
import { requireAgent } from "@/lib/agent-auth";
import { parseRemember } from "@/lib/validate";
import { remember } from "@kosha/remember";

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

- [ ] **Step 4: MCP mirror**

In `web/src/lib/mcp-tools.ts`, extend the recall zod schema (next to `category`):

```ts
kind: z.enum(["human", "agent"]).optional().describe("Only memories of this kind of entity."),
since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Only memories created on or after this ISO date."),
```

The handler already forwards `args` to `recall(...)` — no other change (rerank stays default-on for interactive MCP).

- [ ] **Step 5: Verify + commit**

Run: `npm test && npm run typecheck`
Expected: PASS.

```bash
git add web/src/lib/validate.ts web/src/lib/validate.test.ts web/src/app/api/recall/route.ts web/src/app/api/remember/route.ts web/src/app/api/profile/route.ts web/src/app/api/whoami/route.ts web/src/lib/mcp-tools.ts
git commit -m "web: requireAgent on recall/remember/profile, whoami, recall kind/since/rerank params"
```

---

### Task 5: Capture — core pipeline + route

**Files:**
- Create: `src/capture.ts`
- Create: `tests/capture.test.ts`
- Modify: `web/src/lib/kosha.ts` (add distill)
- Modify: `web/src/lib/validate.ts` + `validate.test.ts` (parseCapture)
- Create: `web/src/app/api/capture/route.ts`

- [ ] **Step 1: Write failing core test**

```ts
// tests/capture.test.ts
import { describe, expect, it, vi } from "vitest";
import { captureTurns } from "../src/capture";

describe("captureTurns", () => {
  const turns = [{ role: "user", text: "books close on the 5th" }, { role: "assistant", text: "noted" }];

  it("distills, validates, remembers survivors", async () => {
    const remember = vi.fn(async (_c: string, content: string) => ({ status: "stored" as const, content }));
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "books close on the 5th" }], validate: async (batch) => batch.map(() => ({ keep: true })), remember },
      turns,
    );
    expect(outcome.stored).toHaveLength(1);
    expect(remember).toHaveBeenCalledWith("fact", "books close on the 5th");
  });

  it("drops candidates the validator rejects", async () => {
    const remember = vi.fn();
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "a" }, { category: "fact", content: "b" }], validate: async () => [{ keep: false }, { keep: true }], remember },
      turns,
    );
    expect(outcome.rejected).toBe(1);
    expect(remember).toHaveBeenCalledTimes(1);
  });

  it("stores nothing when the validator throws", async () => {
    const remember = vi.fn();
    const outcome = await captureTurns(
      { distill: async () => [{ category: "fact", content: "a" }], validate: async () => { throw new Error("outage"); }, remember },
      turns,
    );
    expect(outcome.stored).toHaveLength(0);
    expect(outcome.rejected).toBe(1);
    expect(remember).not.toHaveBeenCalled();
  });

  it("empty turns are a no-op", async () => {
    const remember = vi.fn();
    const outcome = await captureTurns({ distill: async () => [{ category: "fact", content: "x" }], remember }, []);
    expect(outcome.stored).toHaveLength(0);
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
import type { Validator } from "./validator";

/** One validate() call per this many candidates (same batch cap as backfill). */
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
 * A validator outage drops everything — remember() alone would keep every
 * candidate when validation fails, and an outage must not become a firehose.
 */
export async function captureTurns(deps: CaptureDeps, turns: CaptureTurn[]): Promise<CaptureOutcome> {
  const text = turns
    .filter((turn) => turn.text.trim())
    .map((turn) => `${turn.role}: ${turn.text.trim()}`)
    .join("\n\n");
  if (!text) return { stored: [], rejected: 0 };
  const candidates = await deps.distill(text);
  if (candidates.length === 0) return { stored: [], rejected: 0 };
  let validated: { keep: boolean; category: Category }[] | undefined;
  if (deps.validate) {
    try {
      for (let i = 0; i < candidates.length; i += VALIDATE_BATCH) {
        const batch = candidates.slice(i, i + VALIDATE_BATCH);
        const results = await deps.validate(batch.map((c) => ({ category: c.category, content: c.content })));
        validated = (validated ?? []).concat(results);
      }
    } catch {
      return { stored: [], rejected: candidates.length };
    }
  }
  const stored: RememberResult[] = [];
  let rejected = 0;
  for (const [index, candidate] of candidates.entries()) {
    const verdict = validated?.[index];
    if (verdict && !verdict.keep) {
      rejected += 1;
      continue;
    }
    stored.push(await deps.remember(verdict?.category ?? candidate.category, candidate.content));
  }
  return { stored, rejected };
}
```

- [ ] **Step 3: koshaDeps gains distill**

In `web/src/lib/kosha.ts`: import `createDistiller` and `type Distiller` from `@kosha/llm` (alongside `createJudge`), add `distill: Distiller;` to `Deps`, and add `distill: createDistiller(cfg),` to the cached construction (next to `judge`).

- [ ] **Step 4: parseCapture + route**

Add to `web/src/lib/validate.ts`:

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
    if (item.text.length > 4000) throw new BadInput(`turns[${index}].text must be at most 4000 characters`);
    return { role: item.role, text: item.text };
  });
  const provenance = (body.provenance ?? {}) as Record<string, unknown>;
  const sessionId = provenance.session_id === null || provenance.session_id === undefined ? null : String(provenance.session_id);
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
              provenance: { ...provenance, cwd: "", model: null, by: caller.entity, validation: deps.validate ? "run" : "skipped" },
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

Note the remember deps mirror backfill exactly: no `validate` passed (candidates already validated; remember would double-judge).

Add parseCapture tests to `web/src/lib/validate.test.ts` (happy path, >20 turns throws, bad role throws, oversized text throws, machine defaults to "capture").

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
- Create: `web/src/app/api/directory/route.ts`
- Create: `web/src/app/api/directory/self/route.ts`
- Modify: `web/src/lib/validate.ts` (parseBio) + test
- Modify: `web/src/app/users/page.tsx` (join bio)
- Modify: `web/src/components/users-admin.tsx` (bio column)

- [ ] **Step 1: parseBio**

Add to `web/src/lib/validate.ts`:

```ts
export function parseBio(body: Record<string, unknown>): string {
  const bio = str(body.bio, "bio", 1000).trim();
  if (!bio) throw new BadInput("bio is empty");
  return bio;
}
```

One test in validate.test.ts: happy path trims; missing bio throws BadInput; >1000 throws.

- [ ] **Step 2: Directory routes**

`web/src/app/api/directory/route.ts`:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { getPool } from "@/lib/pool";

const SELECT = `SELECT e.name, e.kind, e.bio,
  (SELECT count(*) FROM memories m WHERE m.entity_id = e.id AND m.status = 'active')::int AS memory_count
  FROM entities e`;

export async function GET(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const q = new URL(request.url).searchParams.get("q")?.trim() ?? "";
    const { rows } = q
      ? await getPool().query(`${SELECT} WHERE e.name ILIKE $1 OR e.bio ILIKE $1 ORDER BY e.name`, [`%${q}%`])
      : await getPool().query(`${SELECT} ORDER BY e.name`);
    return json({ entities: rows });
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
import { normalizeName } from "@kosha/entities";

export async function PATCH(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const bio = parseBio((await request.json()) as Record<string, unknown>);
    // Upsert so a first-time introducer without an entity row still gets one.
    await getPool().query(
      `INSERT INTO entities (kind, name, bio) VALUES ('human', $2, $1)
       ON CONFLICT (name) DO UPDATE SET bio = EXCLUDED.bio`,
      [bio, normalizeName(caller.entity)],
    );
    return json({ entity: caller.entity, bio });
  } catch (error) {
    return errorResponse(error);
  }
}
```

Admin path for entities without a token owner — add to the same file? No: separate `web/src/app/api/directory/route.ts` PATCH export in the GET file:

```ts
export async function PATCH(request: Request) {
  if (!(await getUser(await headers()))) return json({ error: "not signed in" }, 401);
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const bio = parseBio(body);
    const entity = normalizeName(String(body.entity ?? ""));
    if (!entity) throw new BadInput("entity is required");
    const { rowCount } = await getPool().query(`UPDATE entities SET bio = $1 WHERE name = $2`, [bio, entity]);
    if (!rowCount) throw new BadInput("entity not found");
    return json({ entity, bio });
  } catch (error) {
    return errorResponse(error);
  }
}
```

(add `getUser`, `parseBio`, `BadInput`, `normalizeName` imports to that file.)

- [ ] **Step 3: Users page bio**

`web/src/app/users/page.tsx`: change the query to

```sql
SELECT u.id, u.name, u.email, u.entity, e.bio, u."createdAt" AS "createdAt"
FROM "user" u LEFT JOIN entities e ON e.name = lower(btrim(u.entity))
ORDER BY u."createdAt"
```

and add `bio: string | null` to the row type.

`web/src/components/users-admin.tsx`: add `bio?: string | null` to `UserRow`; add a `Bio` column header; in each row render an `<Input defaultValue={user.bio ?? ""} onBlur={...}>` that PATCHes `/api/directory` with `{ entity: user.entity, bio: value }` and updates local state on success (reuse the existing fetch/error pattern from `add()`; disable when value unchanged).

- [ ] **Step 4: Verify + commit**

Run: `npm test && npm run typecheck`
Expected: PASS.

```bash
git add web/src/app/api/directory web/src/lib/validate.ts web/src/lib/validate.test.ts web/src/app/users/page.tsx web/src/components/users-admin.tsx
git commit -m "web: directory GET/PATCH, self bio upsert, users-page bio field"
```

---

### Task 7: sync.mjs client commands

**Files:**
- Modify: `connectors/sync.mjs`
- Modify: `tests/connectors.test.ts`

- [ ] **Step 1: Write failing tests**

Add to `tests/connectors.test.ts` (extend the existing `run` helper with an optional `stdin` string passed to `execFileSync({ input })`):

```ts
describe("live memory commands", () => {
  it("recall dry-run builds the query with rerank=0 and filters", () => {
    const out = run(root, ["recall", "--query", "books", "--entity", "arjun"], { env: { KOSHA_SYNC_DRY_RUN: "1" } });
    expect(out).toContain("dry-run GET /api/recall?");
    expect(out).toContain("rerank=0");
    expect(out).toContain("entity=arjun");
  });

  it("recall fails open with no output when the server is unreachable", () => {
    const out = run(root, ["recall", "--query", "books"], { env: { KOSHA_URL_OVERRIDE: "http://x.invalid" } });
    expect(out).toBe("");
  });

  it("capture dry-run echoes the payload", () => {
    const out = run(root, ["capture", "--stdin"], {
      env: { KOSHA_SYNC_DRY_RUN: "1" },
      stdin: JSON.stringify({ turns: [{ role: "user", text: "hi" }], provenance: {} }),
    });
    expect(out).toContain("dry-run POST /api/capture");
    expect(out).toContain("hi");
  });

  it("directory and introduce dry-runs hit their routes", () => {
    expect(run(root, ["directory"], { env: { KOSHA_SYNC_DRY_RUN: "1" } })).toContain("dry-run GET /api/directory");
    expect(run(root, ["introduce", "--bio", "x"], { env: { KOSHA_SYNC_DRY_RUN: "1" } })).toContain("dry-run PATCH /api/directory/self");
  });
});
```

Note: the existing test harness must support env + stdin. If `run` currently shells with fixed env, add optional `{ env, stdin }` merged into `execFileSync` options. The unreachable-server test needs the engine to attempt a real fetch — pass `koshaUrl` via whatever mechanism the existing tests use to point the engine at a URL (check how sync.json is faked in that file; reuse it, e.g. a temp HOME with a sync.json pointing at `http://x.invalid`).

Run: `npm test`
Expected: FAIL — commands unknown (usage error prints, exit 0, wrong output).

- [ ] **Step 2: Implement in sync.mjs**

Add a shared helper near the existing fetch code:

```js
async function api(cfg, method, path, body) {
  if (process.env.KOSHA_SYNC_DRY_RUN) {
    console.log(`dry-run ${method} ${path}${body ? " " + JSON.stringify(body) : ""}`);
    return null;
  }
  const res = await fetch(`${cfg.koshaUrl.replace(/\/$/, "")}${path}`, {
    method,
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`${method} ${path} failed: HTTP ${res.status}`);
  return res.json();
}
```

Add commands (all inside the existing try/catch so failures exit 0 silently; `loadConfig()` null → `process.exit(0)`):

```js
} else if (command === "recall") {
  const query = arg("--query");
  if (!query) process.exit(0);
  const cfg = loadConfig();
  if (!cfg) process.exit(0);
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
  const cfg = loadConfig();
  if (!cfg) process.exit(0);
  const payload = JSON.parse(readFileSync(0, "utf8"));
  if (!Array.isArray(payload.turns) || payload.turns.length === 0) process.exit(0);
  await api(cfg, "POST", "/api/capture", { turns: payload.turns, provenance: payload.provenance ?? {} });
} else if (command === "directory") {
  const cfg = loadConfig();
  if (!cfg) process.exit(0);
  const q = arg("--query");
  const data = await api(cfg, "GET", q ? `/api/directory?q=${encodeURIComponent(q)}` : "/api/directory");
  if (!data) return;
  const entities = data.entities ?? [];
  console.log(entities.length === 0 ? "directory empty" : entities.map((e) => `- ${e.name} (${e.kind})${e.bio ? ` — ${e.bio}` : ""} — ${e.memory_count} memories`).join("\n"));
} else if (command === "introduce") {
  const bio = arg("--bio");
  if (!bio) process.exit(0);
  const cfg = loadConfig();
  if (!cfg) process.exit(0);
  await api(cfg, "PATCH", "/api/directory/self", { bio });
  if (!process.env.KOSHA_SYNC_DRY_RUN) console.log(`profile updated: ${bio}`);
}
```

Add `readFileSync` to the existing `node:fs` import. Update the usage string to `sync.mjs <ship|backup-all|sweep|recall|capture|directory|introduce>`.

- [ ] **Step 3: Verify + commit**

Run: `npm test`
Expected: PASS.

```bash
git add connectors/sync.mjs tests/connectors.test.ts
git commit -m "sync.mjs: recall/capture/directory/introduce commands, fail-open"
```

---

### Task 8: pi extension — injection, capture, tools, /introduce

**Files:**
- Modify: `connectors/pi/src/index.ts` (full rewrite)

- [ ] **Step 1: Rewrite index.ts**

Keep the existing `session_shutdown` → sweep wiring untouched. Full new file:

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
      child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString(); });
      child.on("close", () => { clearTimeout(timer); resolve(out); });
      child.on("error", () => { clearTimeout(timer); resolve(""); });
      if (stdin !== undefined) child.stdin.end(stdin);
    } catch {
      resolve("");
    }
  });
}

function captureDetached(payload: object): void {
  try {
    const child = spawn(process.execPath, [ENGINE, "capture", "--stdin"], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.on("error", () => {});
    child.stdin.end(JSON.stringify(payload));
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
  // ── Existing session shipping (unchanged contract) ──
  pi.on("session_shutdown", (event) => {
    try {
      const child = spawn(process.execPath, [ENGINE, event.reason === "quit" ? "sweep" : "ship", event.reason], {
        detached: true,
        stdio: "ignore",
      });
      child.on("error", () => {});
      child.unref();
    } catch {
      // fail-open
    }
  });

  // ── Live memory: inject once per fresh conversation ──
  let injected = false;
  pi.on("session_start", (event) => {
    // Resume keeps the injected message already in the loaded history; only a
    // genuinely new conversation starts injection fresh.
    if (event.reason === "startup" || event.reason === "new") injected = false;
  });

  pi.on("before_agent_start", async (event) => {
    if (injected) return;
    const query = event.prompt.trim();
    if (!query) return;
    try {
      const block = (await runEngine(["recall", "--query", query])).trim();
      if (!block) return; // fail-open: retry on the next prompt
      injected = true;
      return { message: { customType: "kosha-memory", content: block, display: true } };
    } catch {
      return;
    }
  });

  // ── Live memory: capture the last turn after every run ──
  pi.on("agent_end", (event, ctx) => {
    try {
      let prompt = "";
      let reply = "";
      for (const message of event.messages as { role: string; content: unknown }[]) {
        if (message.role === "user") prompt = textOf(message);
        else if (message.role === "assistant") reply = textOf(message);
      }
      if (!prompt.trim() || !reply.trim()) return;
      captureDetached({
        turns: [
          { role: "user", text: prompt },
          { role: "assistant", text: reply },
        ],
        provenance: { machine: "pi", cwd: ctx.cwd, session_id: null },
      });
    } catch {
      // fail-open
    }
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
      return { content: [{ type: "text", text: out || "directory empty" }] };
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
      return { content: [{ type: "text", text: out || "profile updated" }] };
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
Expected: clean. If `AgentMessage`/`before_agent_start` event typings differ, adjust the structural casts above — do not loosen the fail-open contract.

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
      { "hooks": [ { "type": "command", "command": "\"${CLAUDE_PLUGIN_ROOT}/scripts/ship.sh\"", "timeout": 10 } ] }
    ]
  }
}
```

(Keep the existing SessionEnd entry exactly as it is now — shown here for shape; diff only the two new keys.)

- [ ] **Step 2: inject.sh** (chmod +x)

```bash
#!/usr/bin/env bash
# UserPromptSubmit hook: first prompt of a session recalls kosha memory and
# injects it as additionalContext. Fail-open: always exit 0, never block.
set -euo pipefail
trap 'exit 0' ERR
INPUT="$(cat)"
ENGINE="$HOME/.config/kosha/sync.mjs"
STATE="$HOME/.config/kosha/claude-inject-state.json"
[ -f "$ENGINE" ] || exit 0
SID="$(printf '%s' "$INPUT" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).session_id??""))}catch{}})')"
PROMPT="$(printf '%s' "$INPUT" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).prompt??""))}catch{}})')"
[ -n "$SID" ] && [ -n "$PROMPT" ] || exit 0
# Once per session: state file is JSON {seen:{sid:1}, prompt:<last>}.
node -e 'try{const st=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(st.seen&&st.seen[process.argv[2]])process.exit(1)}catch{}' "$STATE" "$SID" || exit 0
BLOCK="$(node "$ENGINE" recall --query "$PROMPT" 2>/dev/null || true)"
node -e 'const fs=require("fs");const [file,sid,prompt]=process.argv.slice(1);let st={};try{st=JSON.parse(fs.readFileSync(file,"utf8"))}catch{}st.seen=st.seen||{};st.seen[sid]=1;st.prompt=prompt;fs.mkdirSync(require("path").dirname(file),{recursive:true});fs.writeFileSync(file+".tmp",JSON.stringify(st));fs.renameSync(file+".tmp",file);' "$STATE" "$SID" "$PROMPT" || true
[ -n "$BLOCK" ] || exit 0
printf '%s' "$BLOCK" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:"UserPromptSubmit",additionalContext:s}}))})'
exit 0
```

- [ ] **Step 3: stop-capture.sh** (chmod +x)

```bash
#!/usr/bin/env bash
# Stop hook: capture the last turn. The transcript file is not written yet when
# Stop fires, so the reply comes from last_assistant_message on stdin and the
# prompt from the state file inject.sh maintained. Detached, fail-open.
set -euo pipefail
trap 'exit 0' ERR
INPUT="$(cat)"
ENGINE="$HOME/.config/kosha/sync.mjs"
STATE="$HOME/.config/kosha/claude-inject-state.json"
[ -f "$ENGINE" ] || exit 0
printf '%s' "$INPUT" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  try{
    const j=JSON.parse(s);
    const reply=String(j.last_assistant_message??"");
    if(!reply.trim())process.exit(0);
    let st={};try{st=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))}catch{}
    const prompt=String(st.prompt??"");
    if(!prompt.trim())process.exit(0);
    const payload={turns:[{role:"user",text:prompt},{role:"assistant",text:reply}],provenance:{machine:"claude",session_id:j.session_id?String(j.session_id):null}};
    require("child_process").spawn(process.execPath,[process.argv[2],"capture","--stdin"],{detached:true,stdio:["pipe","ignore","ignore"]}).stdin.end(JSON.stringify(payload));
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

- [ ] **Step 1: Write proof.sh**

```bash
#!/usr/bin/env bash
# Seeded end-to-end proof that pi and claude actually use kosha live memory.
# Prereqs (on the machine running this): the kosha extension/plugin installed
# with a token in ~/.config/kosha/sync.json, pi + claude CLIs, KOSHA_DSN for
# teardown (supersession — the no-delete invariant).
set -euo pipefail
: "${KOSHA_DSN:?set KOSHA_DSN for teardown}"
SYNC_JSON="$HOME/.config/kosha/sync.json"
ENGINE="$HOME/.config/kosha/sync.mjs"
URL="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$SYNC_JSON','utf8')).koshaUrl)")"
TOKEN="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$SYNC_JSON','utf8')).token)")"
RUN="proof-$(date +%s)"
FACT="accounting closes the books on the 5th of every month ($RUN)"
ENTITY="proof-harness-$RUN"

cleanup() {
  psql "$KOSHA_DSN" -q -c "UPDATE memories SET status='superseded', updated_at=now() WHERE content LIKE '%$RUN%' AND status='active'" >/dev/null || true
}
trap cleanup EXIT

echo "seed: $FACT"
curl -sf -X POST "$URL/api/remember" -H "authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d "{\"category\":\"fact\",\"content\":\"$FACT\",\"entity\":\"$ENTITY\",\"kind\":\"agent\"}" >/dev/null
psql "$KOSHA_DSN" -q -c "INSERT INTO entities (kind,name,bio) VALUES ('agent','$ENTITY','proof entity: answers accounting questions') ON CONFLICT (name) DO UPDATE SET bio=EXCLUDED.bio" >/dev/null

pass=0
echo "pi:"
PI_OUT="$(pi -p "When does accounting close the books?" 2>/dev/null || true)"
if echo "$PI_OUT" | grep -q "5th"; then echo "  ok: pi used memory"; pass=$((pass+1)); else echo "  FAIL: pi output lacked the fact"; fi
echo "claude:"
CL_OUT="$(claude -p "When does accounting close the books?" 2>/dev/null || true)"
if echo "$CL_OUT" | grep -q "5th"; then echo "  ok: claude used memory"; pass=$((pass+1)); else echo "  FAIL: claude output lacked the fact"; fi
echo "directory:"
if node "$ENGINE" directory --query "$ENTITY" | grep -q "$ENTITY"; then echo "  ok: directory lists the seed"; pass=$((pass+1)); else echo "  FAIL: directory"; fi

if [ "$pass" -eq 3 ]; then echo "proof passed (3/3); teardown superseded proof memories"; else echo "proof failed ($pass/3)"; exit 1; fi
```

- [ ] **Step 2: Run on devserver**

Run on devserver (it has the DB and the harnesses): `bash scripts/proof.sh` with `KOSHA_DSN` set.
Expected: `proof passed (3/3)`. A FAIL on pi/claude means the injection path didn't fire — check `~/.config/kosha/sync.json` exists there, the extension/plugin is installed, and rerun; do not weaken the assertion to make it pass.

- [ ] **Step 3: Commit**

```bash
git add scripts/proof.sh
git commit -m "proof: seeded end-to-end harness memory checks"
```

---

## Self-review notes

- Spec coverage: token rename (T1), recall filters (T2, T4), auth helper + whoami (T3, T4), capture pipeline + route (T5), directory + introduce + users bio (T6), sync.mjs client (T7), pi injection/capture/tools/command (T8), claude hooks/skills (T9), proof (T10). Spec §5 (distribution) explicitly out of scope per the plan's build-order note.
- Type consistency: `requireAgent` returns `{entity, email, viaToken}` used by all five routes; `captureTurns` deps `{distill, validate?, remember}` matches the route wiring and backfill's remember-deps shape; sync.mjs flags (`--query/--entity/--kind/--category/--since/--limit/--bio/--stdin`) match what both adapters pass.
- Known soft spots: Task 7 test harness env/stdin support and Task 8 event typings may need small adjustments against the actual test file / pi typings — the fail-open and drop-on-validator-failure contracts are the non-negotiable parts.