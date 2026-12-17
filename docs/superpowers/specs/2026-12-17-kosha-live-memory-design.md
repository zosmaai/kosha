# Kosha live memory — spec

Kosha memory today reaches an ongoing session only two ways: the agent
*chooses* to call the `remember` MCP tool, or a transcript is uploaded after
session end and distilled nightly. Retrieval is the same story — `recall` is
an MCP tool the model may or may not call. Nothing is enforced. Meanwhile an
audit of the API surface found three auth models (dashboard cookie, MCP OAuth
claims, bearer upload token) with no single agent credential, two output
formats for identical data (MCP prose vs REST JSON), and no live-capture path
at all.

This design makes memory non-optional in the two harnesses that matter — **pi
and Claude Code** — and fixes the API surface so future harnesses (opencode,
codex) follow one pattern: hook → two HTTP calls. Decisions taken during
design: scope is pi + claude first-class; capture is **judge-gated auto**
(a cheap model screens turns; only the settled-decision/correction/fixed-
procedure bar passes); mechanism is **thin adapters + server endpoints** on
the existing devserver app; `upload_tokens` is **renamed** `agent_tokens`
because it now unlocks the whole agent API.

Builds on the shipped connectors (spec `2026-12-14-kosha-connectors-design.md`:
`sync.json` install, `sync.mjs` engine, SessionEnd/sweep hooks, staging →
backfill distillation) and the MCP server (spec `2026-12-13-kosha-mcp-server-design.md`).

## 1. Agent API surface

One agent credential: the bearer token. Every agent-facing route accepts
`Authorization: Bearer <token>` alongside whatever it has today. One auth
helper resolves: session cookie first (dashboard unchanged), else
`resolveUploadToken` → `{userId, entity, email}`. Identity comes from the
token owner; adapters never configure or send it.

| Route | Auth | Consumes | Produces |
|---|---|---|---|
| `GET /api/recall` | +bearer | `q, entity?, category?, kind?, since?, limit` (§3) | `{results: MemoryHit[]}` |
| `POST /api/remember` | +bearer | unchanged body; `by` = token owner | `RememberResult` JSON |
| `GET /api/profile` | +bearer | unchanged | JSON |
| `GET /api/whoami` | new, bearer-only | — | `{entity, email}` |
| `POST /api/capture` | new, bearer-only | `{turns: [{role, text}], provenance}` | `{stored: RememberResult[], rejected: number}` |
| `GET /api/directory` | +bearer | optional `q` (name/bio match) | `{entities: [{name, kind, bio, memory_count}]}` |
| `PATCH /api/directory/self` | bearer-only | `{bio}` | updates the token owner's entity |

- `remember` keeps its attribution rule: `entity` arg = whose memory, `by` =
  caller (token owner). No new attribution logic.
- `capture` reuses `src/decision-judge.ts` + the durability validator + the
  `remember` pipeline — the same bar as backfill. Judge config and model ids
  stay server-side; adapters never see them.
- The MCP surface is untouched (OAuth + prose via `mcp-format.ts`). Hooks and
  future harnesses use the JSON routes; the one formatter lives in the client
  (§4). Dashboard-only routes (`graph`, `users`, `setup`) stay cookie-only.
- Migration: rename `upload_tokens` → `agent_tokens` (table, code refs,
  dashboard label). The token now means "agent token": upload + recall +
  remember + profile + capture + directory + whoami.

## 2. Directory & profiles

Discovery before search: an agent finds the teammate, then recalls from them.

- Schema: one column, `entities.bio text NOT NULL DEFAULT ''` ("what they
  do"). Name + kind exist; email lives on `user`. No new tables.
- `GET /api/directory` lists the whole company (small enough) with optional
  `q` matching name/bio; `memory_count` per entity.
- `PATCH /api/directory/self` is bearer-only and updates the token owner's
  own entity — people manage their profile from inside any harness; the
  dashboard stays the admin path for everyone.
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
  `since` (ISO date, `created_at ≥`).
- Filters mirror onto the MCP `recall` tool schema and `parseRecall` (REST).
- Not added (YAGNI until an agent asks): provenance/machine filters, sort
  options, exact-match mode.

## 4. Adapters & hooks

**`sync.mjs` is the single client.** Both harnesses already shell out to it
(`session_shutdown` → `sweep`, `ship.sh` → `ship`). New commands:

```
node sync.mjs recall    --query "..." [--entity N] [--kind K] [--category C] [--since D] [--limit N]
                        → prints the formatted block (or nothing, exit 0)
node sync.mjs capture   --file <transcript> [--last-turn]   → POST /api/capture
node sync.mjs directory [--query "..."]                     → prints the listing
node sync.mjs introduce --bio "..."                         → PATCH /api/directory/self
```

`recall` enforces a 4s timeout and fail-open semantics: on any error it
prints nothing and exits 0. `capture` is always called detached.

**pi extension** (`connectors/pi`, thin event wiring):

- Keep `session_shutdown` → sweep (existing).
- Inject: `session_start` resets a flag (including on resume, so a resumed
  session re-injects); the first `before_agent_start`
  runs `sync.mjs recall` with the first user message as query and appends
  the block via `systemPromptOptions` mutation. (Implementation note: pin
  down the exact pi ctx API for reading the first user message at
  `before_agent_start` while building.)
- Capture: `agent_settled` → `sync.mjs capture --last-turn`, detached.
- New native tools: `kosha_directory`, `kosha_introduce` (via
  `pi.registerTool`, wrapping the same commands). `recall`/`remember` stay
  MCP — injection makes recall automatic and MCP already serves them; no
  duplicate tool surface.
- `/introduce` command: prompt template walking the agent through the
  questions, then calling `kosha_introduce`.

**claude plugin** (`connectors/claude`, keeps SessionEnd ship):

- Inject: new `UserPromptSubmit` hook — checks first-prompt-of-session (a
  state file under `~/.config/kosha/` keyed by session_id), runs
  `sync.mjs recall`, emits
  `additionalContext` JSON. 5s timeout, `exit 0` always.
- Capture: new `Stop` hook — `sync.mjs capture --file <transcript_path>
  --last-turn`, detached (the existing `( cmd & ) &` pattern from ship.sh).
- `/introduce` skill (SKILL.md) running the same `sync.mjs introduce`.

**Failure contract (both harnesses):** recall failures inject nothing;
capture failures are invisible; neither ever blocks or breaks a session.
Same fail-open rule as the existing sweep/ship hooks.

## 5. Distribution

- **pi:** publish `@zosmaai/pi-kosha` (un-private `connectors/pi`, keywords
  `pi-package`/`pi-extension`), release workflow copied from pi-llm-wiki's
  tag-driven `release.yml` (npm publish + GitHub release). The package ships
  its own copy of `sync.mjs` (copied at release from the repo root — same
  repo, no drift). Install: `pi install npm:@zosmaai/pi-kosha` + token via
  the existing `install.sh`.
- **claude:** the own-marketplace path (`zosmaai/kosha`, `marketplace.json`
  already at repo root) — bump plugin version, add the two hooks + skill,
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
  agent-pack verifications): seed memories via `remember` (e.g. "accounting
  closes the books on the 5th", one teammate bio), then fresh
  non-interactive sessions (`pi -p` / `claude -p`) with a prompt that needs
  that knowledge, asserting the answer comes from memory without being told.
  Runs against devserver with a real token.
- Unit tests: new recall filters (`filterClause`), capture route judge gate
  (mocked), directory routes, `agent_tokens` rename migration, `sync.mjs`
  new commands (fail-open paths).

## Build order

1. Server: rename migration, bearer helper, whoami/capture/directory routes,
   recall filters.
2. Client: `sync.mjs` commands.
3. Adapters: pi wiring + tools + command; claude hooks + skill.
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

- Pi ctx API for the first user message at `before_agent_start` — pin down
  during step 3 (falls back to `turn_start` + message inspection if needed).
- Public-repo decision for the Anthropic directory listing — owner's call,
  needed only at step 5.
