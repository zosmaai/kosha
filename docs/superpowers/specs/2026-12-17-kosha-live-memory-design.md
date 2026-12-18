# Kosha live memory — spec

Kosha memory today reaches an ongoing session only two ways: the agent
*chooses* to call the `remember` MCP tool, or a transcript is uploaded after
session end and distilled nightly. Retrieval is the same story — `recall` is
an MCP tool the model may or may not call. Nothing is enforced. Meanwhile an
audit of the API surface found several auth models (dashboard cookie, MCP
OAuth claims, better-auth bearer device login, upload token) with no single
agent credential, two output formats for identical data (MCP prose vs REST
JSON), and no live-capture path at all.

This design makes memory non-optional in the two harnesses that matter — **pi
and Claude Code** — and fixes the API surface so future harnesses (opencode,
codex) follow one pattern: hook → two HTTP calls. Decisions taken during
design: scope is pi + claude first-class; capture is **judge-gated auto**
(a distiller pulls candidates, the durability validator screens them; only
the settled-decision/correction/fixed-procedure bar passes); mechanism is
**thin adapters + server endpoints** on the existing devserver app;
`upload_tokens` is **renamed** `agent_tokens` because it now unlocks the
whole agent API.

Builds on the shipped connectors (spec `2026-12-14-kosha-connectors-design.md`:
`sync.json` install, `sync.mjs` engine, SessionEnd/sweep hooks, staging →
backfill distillation) and the MCP server (spec `2026-12-13-kosha-mcp-server-design.md`).

## 1. Agent API surface

One agent credential: the bearer token. A single auth helper resolves in a
fixed order: `getUser` first (cookie, or better-auth bearer — the
`kosha-pi` device login already works that way), else `resolveUploadToken`
→ `{userId, entity, email}`. Identity comes from the token owner; adapters
never configure or send it.

| Route | Auth | Consumes | Produces |
|---|---|---|---|
| `GET /api/recall` | +bearer | `q, entity?, category?, kind?, since?, limit, rerank?` (§3) | `{results: MemoryHit[]}` |
| `POST /api/remember` | +bearer | unchanged body; `by` = token owner | `RememberResult` JSON |
| `GET /api/profile` | +bearer | unchanged | JSON |
| `GET /api/whoami` | new, bearer-only | — | `{entity, email}` |
| `POST /api/capture` | new, bearer-only | `{turns: [{role, text}], provenance}` | `{stored: RememberResult[], rejected: number}` |
| `GET /api/directory` | new, cookie+bearer | optional `q` (name/bio match) | `{entities: [{name, kind, bio, memory_count}]}` |
| `PATCH /api/directory/self` | bearer-only | `{bio}` | updates the token owner's entity |

- `remember` keeps its attribution rule: `entity` arg = whose memory, `by` =
  caller (token owner). No new attribution logic.
- **`capture` runs the backfill loop, not `remember()` alone**: distill
  (`createDistiller`) → validate candidates, **dropping** on failure →
  `remember(judge)`. This matters because `remember()` keeps a memory when
  the validator fails and the judge lets everything through on failure with
  a breaker shared with reranking — under per-turn capture, a decision-model
  outage would otherwise store every candidate, breaking "curated, not a
  firehose". Dropping is safe: the session is still shipped and backfilled
  later, which is the real safety net. `koshaDeps()` gains a distiller.
- The MCP surface is untouched (OAuth + prose via `mcp-format.ts`). Hooks
  and future harnesses use the JSON routes; the one formatter lives in the
  client (§4). Dashboard-only routes (`graph`, `users`, `setup`) keep cookie
  auth.
- **Migration ordering is load-bearing**: `ALTER TABLE ... RENAME` must run
  *before* the `CREATE TABLE IF NOT EXISTS` (which never renames), and the
  index renames too. Same for `entities.bio` (`ADD COLUMN IF NOT EXISTS`).
  Acceptance check: **existing tokens keep working after the rename** —
  otherwise every installed `sync.json` silently 401s.

## 2. Directory & profiles

Discovery before search: an agent finds the teammate, then recalls from them.

- Schema: one column, `entities.bio text NOT NULL DEFAULT ''` ("what they
  do"). Name + kind exist; email lives on `user`. No new tables.
- `GET /api/directory` lists the whole company (small enough) with optional
  `q` matching name/bio; `memory_count` per entity.
- `PATCH /api/directory/self` is bearer-only and updates the token owner's
  own entity — people manage their profile from inside any harness. The
  dashboard's users page gains a bio field so admins (and agent entities,
  which have no token owner) can set bios too.
- `/introduce` (pi command + claude skill): asks 2–3 questions — role, what
  you work on, anything the next agent should know — then patches self and
  prints the resulting directory entry so the person sees what agents will
  see.

## 3. Recall filters

Extend `RecallInput` in the one shared place: `filterClause` in
`src/recall.ts` feeds both FTS and vector search, so scoped queries are not
starved by globally-ranked results. That structure stays.

- Existing: `q` (required, semantic), `entity` (name, normalized),
  `category`, `limit ≤ 50`.
- New: `kind` (`human` | `agent` — e.g. "what do the agents know about X"),
  `since` (ISO date, `created_at ≥`), and `rerank=0` — hook recalls skip
  reranking (FTS+vector RRF only) so they stay inside the client's timeout
  budget and don't contend with per-turn capture on the single-slot decision
  model. MCP recall is unreranked today — `mcp-tools.ts` calls
  `recall({ db, embed }, args)` with no reranker — and stays that way (no
  behavior change); rerank is interactive-only (the REST route).
- Filters mirror onto the MCP `recall` tool schema and `parseRecall` (REST).
- Not added (YAGNI until an agent asks): provenance/machine filters, sort
  options, exact-match mode.

## 4. Adapters & hooks

**`sync.mjs` is the single client.** Both harnesses already shell out to it
(`session_shutdown` → `sweep`, `ship.sh` → `ship`). New commands:

```
node sync.mjs recall    --query "..." [--entity N] [--kind K] [--category C] [--since D] [--limit N]
                        → prints the formatted block (or nothing, exit 0)
node sync.mjs capture   --stdin     → reads {prompt, reply, provenance} JSON, POSTs /api/capture
node sync.mjs directory [--query "..."]                     → prints the listing
node sync.mjs introduce --bio "..."                         → PATCH /api/directory/self
```

Adapters extract the turn themselves and pipe JSON to `capture --stdin` —
`sync.mjs` has no dependencies and does not parse transcripts. It maps
`{prompt, reply}` onto the `turns` shape `POST /api/capture` consumes (§1),
truncating each turn to 4000 characters so the route's cap never fires from
the harness. **"Last turn"
means the user prompt + the assistant's final text** (no tool output), the
same text shape the backfill distiller sees. `recall` enforces a 4s timeout
and fail-open semantics: on any error it prints nothing and exits 0.
`capture` is always called detached. The injected block mirrors the line
shape of `mcp-format.ts` (`- [category] (entity, date) content`) with a
size cap: limit 5, ~2 KB.

**pi extension** (`connectors/pi`, thin event wiring):

- Keep `session_shutdown` → sweep (existing).
- Inject: the first `before_agent_start` of a session returns
  **`{message}`** from its handler — a custom message that stays in session
  history, unlike a one-shot `systemPrompt` that pi resets on the next
  prompt. The query is `event.prompt` (the user's first message). The flag
  is set once per session; **resume does not re-inject** — the message is
  already part of the loaded history.
- Capture: `agent_settled` → last user prompt + final assistant text from
  the run context, piped to `sync.mjs capture --stdin`, detached.
- New native tools: `kosha_directory`, `kosha_introduce` (via
  `pi.registerTool`, wrapping the same commands). `recall`/`remember` stay
  MCP — injection makes recall automatic and MCP already serves them; no
  duplicate tool surface.
- `/introduce` command: prompt template walking the agent through the
  questions, then calling `kosha_introduce`.

**claude plugin** (`connectors/claude`, keeps SessionEnd ship):

- Inject: new `UserPromptSubmit` hook — checks first-prompt-of-session (a
  state file under `~/.config/kosha/` keyed by session_id), runs
  `sync.mjs recall`, emits `additionalContext` JSON. 5s timeout, `exit 0`
  always. The same state file stores that session's prompt text for capture.
- Capture: new `Stop` hook — **the transcript file is not written yet when
  Stop fires**, so the hook reads `last_assistant_message` from its stdin
  JSON (the documented field; anthropics/claude-code#74340), combines it
  with the prompt saved at UserPromptSubmit, and pipes both to
  `sync.mjs capture --stdin`, detached (the existing `( cmd & ) &` pattern).
- Skills: `/introduce` (SKILL.md running `sync.mjs introduce`) plus a
  `kosha` skill teaching the agent to run `sync.mjs directory` and
  `sync.mjs recall` when it needs teammate or company knowledge — claude
  agents get no native tools, so the skill is their directory/recall path.

**Failure contract (both harnesses):** recall failures inject nothing;
capture failures are invisible; neither ever blocks or breaks a session.
Same fail-open rule as the existing sweep/ship hooks.

**Double processing is expected:** live capture and the SessionEnd
ship/nightly backfill both distill the same turns. The `remember` duplicate
judge is the intended dedup between them; it doubles distillation LLM cost,
which is accepted for live correctness.

## 5. Distribution

- **pi:** publish `@zosmaai/pi-kosha` (un-private `connectors/pi`, keywords
  `pi-package`/`pi-extension`), release workflow copied from pi-llm-wiki's
  tag-driven `release.yml` (npm publish + GitHub release). The package ships
  its own copy of `sync.mjs` (copied at release from the repo root — same
  repo, no drift). Install: `pi install npm:@zosmaai/pi-kosha` + token via
  the existing `install.sh`.
- **claude:** the own-marketplace path (`zosmaai/kosha`, `marketplace.json`
  already at repo root) — bump plugin version, add the two hooks + skills,
  run `claude plugin validate ./connectors/claude --strict`.
- **Anthropic directory** (visibility listing): requires a public repo, a
  paid claude.ai plan, and a human submitting at claude.ai/directory/manage.
  Engineering preps everything (validation, README, data-handling answers,
  pre-submission checklist); making `zosmaai/kosha` public and the portal
  submission itself are the owner's actions.

## 6. Proof

The requirement is *real evidence* the harnesses use memory when a task
needs company or teammate knowledge — not just "installed".

- `scripts/proof.sh` (seeded end-to-end, the pattern proven by the nandi
  agent-pack verifications): seed memories under a **dedicated proof
  entity** (e.g. `proof-harness`, kind `agent`) with distinctive
  `PROOF-<run>`-prefixed content, seed its bio by direct DB insert
  (`PATCH /api/directory/self` can only edit the token owner), then fresh
  non-interactive sessions (`pi -p` / `claude -p`) with a prompt that needs
  that knowledge — the claude side uses the `kosha` skill's
  directory/recall path — asserting the answer comes from memory without
  being told.
- **Teardown:** supersede every proof memory via SQL (recall is
  active-only, so superseded entries vanish from recall; the entity row
  remains as a harmless tombstone — FKs prevent deletion while memories
  reference it). Memories cannot be deleted, only superseded — that is the
  invariant the teardown respects. The proof window briefly exposes
  proof-entity memories to global recall; the distinctive prefix and
  immediate teardown keep that acceptable. Runs against devserver with a
  real token.
- Unit tests: new recall filters (`filterClause`), capture route
  distill→validate-drop→remember pipeline with a mocked failing validator
  (asserts nothing is stored on outage), directory routes, rename migration
  ordering (existing token still resolves), `sync.mjs` new commands
  (fail-open paths).

## Build order

1. Server: rename migration, auth helper, whoami/capture/directory routes,
   recall filters, bio column + users-page field.
2. Client: `sync.mjs` commands.
3. Adapters: pi wiring + tools + command; claude hooks + skills.
4. Proof script green on both harnesses.
5. Distribution: npm release, marketplace bump, directory submission prep.

Steps 1–4 are one implementation plan; step 5 is release work that follows.

## Non-goals

- opencode/codex adapters (they follow the pattern later).
- Finer token scopes than "the owner's breadth" — the write breadth is a
  deliberate invariant.
- MCP surface changes beyond mirroring the new recall filters.
- Dashboard redesign; the users/setup pages keep their cookie auth.

## Open items

- Public-repo decision for the Anthropic directory listing — owner's call,
  needed only at step 5.
