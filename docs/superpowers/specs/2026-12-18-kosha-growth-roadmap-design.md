# kosha growth roadmap — design

**Date:** 2026-12-18
**Status:** approved design, pending spec review (rev 6 — owner decision resolved: chat-LLM fallback validator)
**Goal:** make kosha the best fully-open-source, self-hostable, harness-neutral memory tool on PostgreSQL — robust enough that an individual or company can manage their entire *work* memory and never lose it. Launch on Product Hunt only after every ticket in this roadmap lands.

## Decisions (from brainstorming, 2026-12-18)

1. **pi-llm-wiki concept → DB-level representation model** (not a file connector). The Karpathy-style curated wiki — sources → atomic insights → links, with supersession — implemented in Postgres tables. kosha already has ~60% (entities, categories fact/lesson/howto, supersession, provenance); gaps: link edges, ingest pipeline.
2. **Data sources: B + D, company/work focus.** Sessions + Google Workspace (gmail/Drive/Docs/Chat) built-in, plus a connector framework so users configure their own sources via the dashboard. Personal-life scope excluded.
3. **Durability bar: C + dashboard-managed backups.** Backup/restore tooling + export/import + append-only (supersede-only, provenance) guarantee, AND a dashboard backup/restore settings UI: schedule, destination, retention, backup list, restore-to-any-point (WAL archiving → PITR).
4. **Benchmark: D (ablation + scale), gated on a retrieval fix.** Current recall returns noise ("random shit all the time" — owner's own diagnosis). Fix relevance first; benchmark proves it afterward. The published claim is "retrieval quality, proven by ablation + scale" — *not* "best in class" unless an outside baseline is added later.
5. **Hook-based auto-capture: in the pipeline now.** pi inject+capture and Claude Stop-capture already ship, gated via `captureTurns`. This ticket adds opencode capture + precision/latency metrics. Runs alongside A2 (capture uses the validator, not recall). Launch gate = all tickets done.
6. **Scope: engineering + launch tasks** (README/demo, listing submissions incl. best-memory-plugins PR, docs, PH kit).

**Roadmap approach:** quality-first spine — fix recall → wiki-in-DB → capture breadth → durability → proof → launch. Since launch is gated on *all* tickets, phases are dependency ordering, not gates.

## Invariants this roadmap must not break (AGENTS.md)

- **Curated, not a firehose.** No raw transcripts or emails are ever stored. Source "packets" are provenance records (harness, session id, content hash, timestamp) — never content. Only extracted, validated insights are stored.
- **Three categories only** (`fact`, `lesson`, `howto`) — preserved for all insight rows.
- **Supersession, not deletion.** No hard deletes anywhere, including imports and "deletes" from source systems (tombstoned via supersession + the redaction step below). Append-only applies to memory *content*; link edges are mutable metadata.

## The gated ingest path (named, so planners build one thing)

Extracted candidates from connectors/ingest/backfill go through **`captureTurns` (`src/capture.ts`)**: validate → **store nothing on validator absence/failure** (fail-closed) → remember.

**B1 extends `captureTurns` in three ways:**
1. **Accepts plain text + provenance** (not just `{role, text}` turns), so non-turn sources (Gmail items, Drive docs) use the same path without double-distilling. **Long text is chunked internally** (reuse `chunkText`), so callers never chunk.
2. **Three-way outcome report:** `stored` / `rejected` (validator ran and said no) / `unvalidated` (validator absent or outage). Backfill marks `unvalidated` files **failed and keeps them for retry** — it must never record an outage file as processed, because `nightly-sweep.sh --cleanup` would delete it (permanent data loss). Today's backfill already keeps validator-throw files; the migration must preserve that.
3. **Builds the chat-LLM fallback validator** (owner decision above) as part of the validator resolution.

**B1 migrates `scripts/backfill.ts` onto `captureTurns`.**

**Deliberate exceptions** (documented, not contradictions):
- Explicit `remember` via MCP/REST (human/agent intent; validator failure keeps the memory — existing behavior, `src/remember.ts`).
- E3 import (restored rows are not re-judged; they carry original provenance).

**Validator resolution (owner decision, 2026-12-18): (b) fallback validator on the chat LLM.** Resolution order: System One decision endpoint if configured (`KOSHA_DECISION_ENDPOINT`); otherwise a fallback validator running on the configured chat LLM (`KOSHA_LLM_*`, already required by `remember`). A default install therefore validates and ingests out of the box; the decision endpoint stays the precision upgrade, not a hard dependency. The fallback validator is fail-closed like the rest: validator error → nothing stored, files kept for retry.

## Workstream A — Retrieval quality (spine; everything depends on this)

### A1. Recall relevance audit
Reproduce the noise complaint as concrete query→result pairs against the real corpus (~292 memories from one backfilled batch + team sessions). Walk the full recall path and document failure modes with root causes: embedding model/dim mismatch, FTS-vs-vector weighting, RRF fusion weights, missing score threshold, judge rerank off/weak, entity scoping too loose/tight.
**Privacy rule:** real-corpus examples are used locally for diagnosis only and are NEVER committed. Any committed failure-mode doc uses synthetic or redacted examples. A3's fixtures are synthetic (fictional company, entities, memories — same pattern as the README demo).
*Done = failure-mode doc (synthetic/redacted examples); each mode has a root cause; synthetic fixture set derived from them.*

### A3. Benchmark harness (built before A2 so the fix is measured)
- **Runner: script (`npm run bench`) on a self-hosted devserver runner** — GitHub-hosted runners cannot reach tailnet embedding/judge endpoints. **Trigger restriction (public repo — fork-PR RCE risk on devserver): bench job triggers on push to main and `workflow_dispatch` ONLY. Fork code reaches devserver only when a maintainer pushes the reviewed commit to a branch in the base repo and dispatches the bench on it. If a `pull_request` trigger is ever added, set "require approval for all outside collaborators" (GitHub's default only stops first-time contributors).**
- **Models: pinned set, recorded in results** (embeddinggemma-2, dim 768 + the judge model id). Targets are valid only against the pinned set; F2's "reproducible runner" includes model ids + runner spec.
- Ablation arms: full pipeline vs no-judge vs FTS-only vs vector-only. Metrics: recall@k, precision-in-top-k, noise rate (A1 synthetic examples), p50/p95 latency. Must cover link-traversal recall paths once B2 lands (A3 re-run after B2; F2's published numbers come from a run that includes them).
*Done = bench green on synthetic corpus; target numbers derived from A1 baseline (defaults: precision@5 ≥ 0.90, noise ≤ 0.10, recall@5 ≥ 0.80, against the pinned model set).*

### A2. Recall relevance fix
Implement per root cause: thresholds, weights, query understanding, rerank.
*Done = meets A3's targets (defaults above, or A1-derived equivalents) against the pinned model set; existing tests green.*

**Chain: A1 → A3 (scaffold + targets) → A2 → A3 (full ablation).**

## Workstream B — Wiki in DB (Karpathy concept, Postgres-native)

### B1. Schema + ingest pipeline
- **Atomic insights = rows in the existing `memories` table** (categories fact/lesson/howto preserved). No new insight table.
- **Source packets: reuse the existing `backfilled_files` table** (sha256, session_id, entity) as the provenance record; extend columns as needed. No raw content (firehose invariant).
- **Link edges:** new table connecting memories, with explicit endpoint columns: `related` is memory→memory; `derives-from` is memory→packet (a `backfilled_files` row). Types: `related`, `derives-from` only — **supersession stays the `memories.superseded_by` column** (single source of truth; no `supersedes` edge type). **Edge creation rule (defined here, because B2's link-chain depends on it):** extraction emits `derives-from` (insight → source packet) for every stored insight, and `related` (insight ↔ insight) between insights extracted from the same source whose embeddings cosine ≥ 0.8.
- **`captureTurns` extension + backfill migration** (see gated ingest path above).
- **Topic map: dropped from v1.** Grouping by entity+category duplicates the existing `memories_scope` index and adds nothing as a recall path. Revisit if a real topic signal emerges.
*Done = a backfilled session produces linked, curated insights in Postgres via `captureTurns` (fail-closed on validator absence; outage files kept for retry), with provenance rows and `derives-from`/`related` edges, no raw content stored.*

### B2. Recall integration
Link traversal as a recall path; **supersession handled at query time: following `superseded_by` chains, never traversing superseded nodes, never mutating edges**; recall results cite the memory they came from.
*Done = a query can surface an answer via a link chain, not just similarity; A3 re-run green with link paths.*

### B3. Dashboard wiki view
Browse memories/links/graph (web has `/api/graph` + memories routes); admin sees curation state — superseded chains, orphan insights, per-source ingest counts (no "pending extractions": `captureTurns` is synchronous; it stores or drops). (Admin role exists: People page, `docs/users.md`.)

## Workstream C — Capture breadth (hooks + connectors)

### C1. Live hook auto-capture (extends merged live-memory work)
**Already shipped:** pi inject+capture (`connectors/pi/src/index.ts`), Claude Stop-capture (`connectors/claude/hooks`), both gated via `/api/capture` → `captureTurns`. **C1 scope: opencode live capture** (parity with pi/claude — today opencode only ships sessions) + metrics:
- Capture-precision: judge-accepted candidates rated relevant by a human on a sample ≥ 0.9.
- Latency: the hook returns immediately (capture runs detached); the p95 ≤ 2s budget measures **capture completion** (detached child), measured async.
*Done = a turn in all three harnesses becomes a gated memory in-session; metrics pass. Runs alongside A2.*

### C2. Google Workspace connector (work scope)
- **Auth: one service account with domain-wide delegation** (admin-set-up), NOT per-user keyring OAuth. Per-user OAuth out of scope for v1.
- **Scope units (all four sources defined — no accidental privacy reach):**
  - **Gmail: named mailboxes (users) + optional label/query filter.** Each mailbox maps to an entity via per-source config.
  - **Drive: named shared drives or folders.**
  - **Docs: via Drive folder membership** (a doc is in scope iff it lives in a configured folder).
  - **Chat: named spaces.**
  - NOT sender-domain filtering (would drop customer/partner email); NOT whole-domain ingestion.
- **Work-scope enforcement: explicit scope config, no default = nothing ingests.** `KOSHA_ALLOWED_DOMAINS` remains the *login* gate only (empty = any domain, existing behavior); it is NOT content filtering.
- **This ticket also builds the minimal runtime + config path** (so C2 doesn't depend on D1): the server-side worker (defined in D1) + a config API/CLI writing scopes to D0's encrypted store. D1 later wraps the same store in a UI.
- Ingests into `captureTurns` (the gated path; depends on B1's plain-text extension).
*Done = an explicitly-configured mailbox/shared drive/space's items become gated memories under their mapped entity; with no scopes configured, nothing ingests.*

### C3. Connector framework + source config
- **Shape: declarative, not user-uploaded code.** An adapter registry: built-in adapters (sessions, google) plus contributed adapters added via PR. Users configure adapter instances declaratively; they do not write or upload code (no code-execution surface).
*Done = adding a built-in adapter requires code (PR); **adding a source instance = a config row, no code** (via C2's config API now, D1's UI later).*

## Workstream D — Dashboard (configure everything)

### D0. Encrypted secret/config store (prerequisite)
Crypto helper + storage table: values encrypted at rest with an env master key. Used by C2 (connector creds/config), E1 (backup destination creds), D1, D2. **DR note: an offline copy of the master key + destination creds is the ONE allowed exception to "never in config files"** (documented in E1's restore recipe; required for recovery after DB loss — the sidecar needs the key to decrypt destination creds).
*Done = write/read roundtrip encrypted; no plaintext secrets in DB rows.*

### D1. Data-source config UI
"Define what we pull": enable/disable sources, scopes, schedule (on-change vs cron), per-source entity mapping — wrapping C2's config API/store in a UI. Secrets come from D0.
**Runtime: the server-side worker is a SEPARATE compose service** (same image as the app, different command), reusing backfill/capture code. NOT `connectors/sync.mjs` (the dependency-free client engine bundled into the npm package, running on user machines). **Migrations run one-shot from the app service only** — the worker never migrates, so the two never race.
*Done = admin enables a source + scopes + schedule from the dashboard; worker runs it; secrets encrypted via D0.*

### D2. Recall + judge settings UI
Thresholds, rerank on/off, judge endpoint/model, entity scoping — the A2 knobs become admin-configurable, not env-var-only. Judge credentials stored via D0.

## Workstream E — Durability ("never lose the data")

### E1. Backup/restore subsystem
- **Supported deployment: self-hosted Postgres only** (the compose `pgvector/pgvector:0.8.7-pg18-trixie` image). Managed Postgres (RDS/Neon) unsupported in v1 — documented.
- **Tooling: WAL-G sidecar container** — streams WAL from the separate container over replication (`wal-g wal-receive`); the DB data volume is mounted into the sidecar for base backups. pgBackRest rejected: its `archive_command` needs the binary inside the DB container, breaking the sidecar isolation.
- **Replication prerequisites (E1 builds these):** `pg_hba` entry for `replication` + a **documented runbook command** for existing installs (the file lives inside the db data volume, which the app service cannot edit — the runbook step is a manual `docker compose exec` edit + reload); a dedicated REPLICATION role (not the `brain` superuser); `max_slot_wal_keep_size` so a dead sidecar's slot can't fill the disk.
- **RPO:** state a target (default ≤ 5 min) via `archive_timeout` or a periodic `pg_switch_wal()` — a low-write DB fills 16 MB segments slowly, so the newest data could sit in an unshipped segment otherwise.
- **Restore mechanism (no Docker socket anywhere):** a **custom `db-restore` image (pgvector + wal-g layer)** pre-declared in compose on another port. Its entrypoint waits for a marker file on a shared volume; on marker: `wal-g backup-fetch` into its volume, write `recovery.signal` + `restore_command` reading WAL the sidecar staged into the same shared volume, then start. **The marker/control API passes `recovery_target_time` (or LSN) for PITR** — staging WAL alone only recovers to end-of-staged-WAL. **Destination creds + master key are handed to `db-restore`** (from the sidecar, which decrypts via D0) — required after DB loss, when the app's store is gone. PITR works on a whole cluster; it cannot restore into a database inside the live cluster.
- **Sidecar control API:** authenticated (token), reachable on the compose network only; dashboard → sidecar API → stages WAL + marker → db-restore fetches and starts.
- **Post-restore side instance:** exposed on its port for inspection; export via E3; **cutover is a manual runbook** (dashboard never destroys live data; in-place PITR is runbook-only).
- Retention policy; PITR targets; documented restore recipe incl. DR (offline master-key + creds copy per D0).
- Destination credentials encrypted via D0 (local directory + S3-compatible).
*Done = backup + restore-to-db-restore drill passes (seed → backup → mutate → restore → verify).*

### E2. Dashboard backup settings
Schedule, destination, retention, backup list, restore-to-any-point picker (triggers the sidecar restore above).
*Done = drill driven from the dashboard UI passes. Drill runs on a GitHub-hosted runner (needs Docker, not tailnet).*

### E3. Export/import + append-only guarantee
- Full JSONL/markdown export per entity; import path.
- **Import: keep original UUIDs** (re-keying would break `superseded_by` chains); dedupe on (entity, content_hash) among **active** rows only (a superseded memory with identical text must not block a new active one — requires a new `content_hash` column); never update; re-embed on import; provenance preserved. Import does not re-judge (documented exception).
- **No hard deletes** (contradicts supersede-only): deletions from source systems tombstone via supersession. **Redaction step (admin-only):** a leaked secret or personal data is erased from the **active view** by superseding the memory with a `[redacted]` tombstone — recall and the dashboard never surface the original. **Known limitation (honest):** the original content remains in the DB row and in backups until retention expires; this does NOT conflict with append-only (content is never overwritten), and true byte-level erasure would require breaking append-only — explicitly rejected. Audit trail verifies provenance on every row.
- Automates E2's restore drill in CI.
*Chain: E1 → E2 → E3.*

## Workstream F — Proof

### F1. Scale test
Seed 1M memories via a committed synthetic generator **that creates link edges too** (so 1M-scale numbers cover link paths, as F2 implies); run on **devserver** (not omarchy, not GH-hosted); report recall@k, p50/p95 latency, judge throughput against the pinned model set. Honest numbers, published method.

### F2. Publish results
A3 ablation (including link paths, post-B2 re-run) + F1 scale numbers in README with reproducible runner (script + pinned model ids + runner spec). Claim wording: "retrieval quality proven by ablation + scale" — not "best in class".

## Workstream G — Launch

### G1. README/demo refresh
Demo gif, architecture diagram, benchmark numbers (F2), one-command quickstart. **Quickstart works out of the box** (chat-LLM fallback validator per the owner decision above).

### G2. Listing submissions
PR to Glen-Web-App/best-memory-plugins (the list from the r/LocalLLaMA thread), awesome-lists, refresh pi/claude/opencode marketplace entries. *Depends on F2 (numbers exist).*

### G3. Product Hunt kit
Launch checklist, assets, tagline built on the two proven claims: *company memory that retrieves without noise* + *never loses data, restorable to any point*.

## Dependency chain

```
A1 → A3(scaffold+targets) → A2 → A3(full)
B1 → B2 → B3 ;  D0 + B1 → C2 → C3 → D1 ;  C1 alongside A2
A3(full) + B2 → A3 re-run (link paths) → F1 → F2 → {G1, G3} ;  F2 → G2
D0 → E1 → E2 → E3 ;  D0 → D2 ;  A2 → D2
```

Parallelizable: A with B; C1 with A2; E after D0.

## Out of scope

- Personal-life memory (Q2: company/work only).
- Multi-node/HA replication; in-place dashboard PITR; cutover automation (single-box tailnet product).
- Graph database / Dolt backends (PostgreSQL is the constraint).
- Managed Postgres support (v1); per-user Google OAuth (v1); user-uploaded connector code (never — security); sender-domain content filtering; whole-domain Gmail ingestion.
- Topic map (dropped from v1 — duplicates `memories_scope` index).
- Outside-baseline comparison for the "best" claim (optional future work).
- Any launch activity before all tickets land (user's gate).

## Success criteria

- Recall on synthetic fixtures meets A3 targets against the pinned model set (A2 + A3 metrics); real-corpus examples never committed.
- A query can be answered via a wiki link chain (B2), and A3's published numbers include link paths.
- A turn in pi/claude/opencode becomes a gated memory in-session; capture-precision ≥ 0.9 (C1).
- Backfill and connectors are all fail-closed through `captureTurns` with three-way outcome reporting (outage files kept for retry); with no scopes configured, nothing ingests (B1/C2).
- A default install ingests memories out of the box (chat-LLM fallback validator); the decision endpoint is an optional precision upgrade.
- Admin configures sources + backups + recall settings entirely from the dashboard (D1/D2/E2); secrets encrypted via D0; offline DR key copy documented.
- Restore-to-db-restore drill passes in CI (E1/E2/E3); no hard deletes; redaction tombstones work.
- README publishes ablation + 1M-scale numbers with a reproducible runner (script + model ids + devserver runner) (F2).
- Listed on best-memory-plugins; PH kit ready (G2/G3).