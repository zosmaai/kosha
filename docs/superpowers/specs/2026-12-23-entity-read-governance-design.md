# Entity-Level Read Governance for Kosha

Date: 2026-12-23
Status: approved design (owner), pending spec review
Branch: `access-control` (worktree `../kosha-access-control`)

## Problem

Kosha is the company's curated memory, and today every authenticated user and
agent can read every entity's memory: `recall` and `profile` span the whole
store and the caller's identity is never a filter. The owner wants governance
so sensitive memories (his own, managers') do not reach the wrong people —
reliably, and at scale as headcount grows.

Current state (verified in code):

- Identity: Better Auth user → one `entity` each; Google sign-in gated by
  `KOSHA_ALLOWED_DOMAINS`. Agents write under the signer's token/entity
  (`web/src/lib/agent-auth.ts`, `web/src/lib/mcp-claims.ts`).
- Reads: `recall` and `profile` (MCP + REST + dashboard) span every entity.
- Writes: `remember` accepts an optional `entity` argument; any caller may
  write into any entity, attributed via `by` provenance
  (`web/src/lib/mcp-claims.ts:43` `rememberTarget`). This breadth is a stated
  invariant in AGENTS.md.
- No access-control table, column, or concept exists in `src/schema.sql`.

## Decisions (owner-approved)

1. **Model A — entity flag + roles.** Sensitive entities are marked
   `restricted`; a small set of roles decides who sees them. Chosen over
   per-user allowlists (O(people²) administration, silent drift) and org
   hierarchy (needs org data kept current). Org hierarchy (option C) is a
   later extension: it would only pre-select which entities get the flag, so
   nothing in this design changes when it lands.
2. **Reads only.** `remember` and token uploads stay exactly as today —
   writes remain open to any entity, attributed via `by`. The stated problem
   (sensitive info *reaching* the wrong people) is a read problem; write
   gating can layer on later with the same rule.
3. **Default posture: feature off, entities public by default.** The global
   switch ships **off** (deploy = zero behavior change); the owner enables it
   from the dashboard after deploying to prod, then marks restricted entities
   manually. Entities default to `public`; only flagged exceptions are hidden.
4. **No decision-model gate.** The judge (`src/decision.ts`) stays out of
   enforcement: it is probabilistic and fails open by design for dedupe; for
   ACLs fail-open means leaks and fail-closed means every recall dies when the
   judge hiccups (breaking "recall never fails a task"). Enforcement is a
   deterministic SQL predicate: exact, explainable, free, no new dependency on
   `cachyos:5040`. (A judge-based "this looks sensitive, mark it?" suggestion
   layer is a possible later addition, not v1.)

## Design

### 1. Data model

- `entities.visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN
  ('public','restricted'))` — added in `src/schema.sql` (CREATE TABLE) and as
  an idempotent `ALTER` in `src/migrate.ts` for existing databases.
- Global switch: settings row `accessControl.enabled` (boolean, default
  absent/false). Fits the existing D2 runtime-settings pattern (env/file is
  the default; a DB row overrides per request).
- Admin identity: emails listed in env `KOSHA_ADMIN_EMAILS` (comma
  separated), same pattern as `KOSHA_ALLOWED_DOMAINS`. Deterministic,
  survives DB resets, no bootstrap race. No role column or role-management UI
  in v1 — everyone not in the list is a member. Agents inherit the signer's
  admin status through their token's email.

### 2. Enforcement rule

When the flag is on, a caller may see a memory if:

```
entity.visibility = 'public'  OR  entity.name = caller.entity  OR  caller.isAdmin
```

- Members: own entity + all public entities.
- Admins: everything.
- Own entity is always visible, regardless of flag.
- Flag off: no predicate is added anywhere; behavior is identical to today.
- Fail-safe: flag on + unexpected state (missing/failed role lookup) → treat
  as member, never admin.

### 3. Enforcement points (every read site returning memory content)

- MCP tools: `recall`, `profile` (`web/src/lib/mcp-tools.ts`).
- REST: `/api/recall`, `/api/profile`, `/api/graph`, `/api/memories`.
- Dashboard pages: `/profile/[entity]`, `/graph`.
- Inside `src/recall.ts`: the predicate joins `filterClause` (both vector and
  FTS searches) **and** the link-traversal/chain-resolution queries
  (`fetchLinked`, `resolveChains`) — otherwise supersession chains could walk
  into restricted rows and leak content.
- Deliberately ungated: `remember` (decision 2), directory memory-counts
  (`web/src/lib/directory.ts` — reveals existence, not content), People page.

### 4. Shape of the code

- Core (`src/`): a pure SQL-clause builder + an optional viewer/scope
  parameter threaded through `recall` and `profile`. Core stays settings-free;
  the web layer decides gating and passes it down.
- Web (`web/src/lib/`): one module resolving the caller's gating context
  (flag + admin list + caller entity/email → `{ gated, callerEntity,
  isAdmin }`), consumed by the MCP tools, REST routes, and pages.
- Admin surfaces: per-entity `public ⇄ restricted` toggle on the
  People/Directory surface (admin-only); the enable switch on the Settings
  page (admin-only).

### 5. Tests & docs

- Unit tests per repo convention (no database): predicate builder, flag and
  admin-list resolution, fail-safe behavior, each call site gated, chain
  traversal gated, flag-off produces untouched SQL.
- `docs/users.md` gains an access-control section; AGENTS.md invariant note
  updated (reads governed when the flag is on; write invariant unchanged).

### 6. Rollout

1. Deploy — flag off, zero behavior change.
2. Owner enables `accessControl.enabled` from the dashboard.
3. Owner marks his entity and managers' entities `restricted`.
4. Later (optional): org-hierarchy pre-selection, write gating,
   judge-based sensitivity suggestions.

## Out of scope (v1)

Write gating; per-user allowlists; org hierarchy; judge-based sensitivity
suggestions; gating directory counts; role management UI.