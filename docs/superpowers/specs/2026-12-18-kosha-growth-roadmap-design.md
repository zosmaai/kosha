# kosha growth roadmap — design

**Date:** 2026-12-18
**Status:** approved design, pending spec review (rev 4 — third-review fixes applied)
**Goal:** make kosha the best fully-open-source, self-hostable, harness-neutral memory tool on PostgreSQL — robust enough that an individual or company can manage their entire *work* memory and never lose it. Launch on Product Hunt only after every ticket in this roadmap lands.

## Decisions (from brainstorming, 2026-12-18)

1. **pi-llm-wiki concept → DB-level representation model** (not a file connector). The Karpathy-style curated wiki — sources → atomic insights → links, with supersession — implemented in Postgres tables. kosha already has ~60% (entities, categories fact/lesson/howto, supersession, provenance); gaps: link edges, ingest pipeline.
2. **Data sources: B + D, company/work focus.** Sessions + Google Workspace (gmail/Drive/Docs/Chat) built-in, plus a connector framework so users configure their own sources via the dashboard. Personal-life scope excluded.
3. **Durability bar: C + dashboard-managed backups.** Backup/restore tooling + export/import + append-only (supersede-only, provenance) guarantee, AND a dashboard backup/restore settings UI: schedule, destination, retention, backup list, restore-to-any-point (WAL archiving → PITR).
4. **Benchmark: D (ablation + scale), gated on a retrieval fix.** Current recall returns noise ("random shit all the time" — owner's own diagnosis). Fix relevance first; benchmark proves it afterward. The published claim is "retrieval quality, proven by ablation + scale" — *not* "best in class" unless an outside baseline is added later.
5. **Hook-based auto-capture: in the pipeline now.** pi inject+capture and Claude Stop-capture already ship, gated via `captureTurns`. This ticket adds opencode capture + precision/latency metrics. Runs alongside A2 (capture uses the validator, not recall — no dependency). Launch gate = all tickets done.
6. **Scope: engineering + launch tasks** (README/demo, listing submissions incl. best-memory-plugins PR, docs, PH kit).

**Roadmap approach:** quality-first spine — fix recall → wiki-in-DB → capture breadth → durability → proof → launch. Since launch is gated on *all* tickets, phases are dependency ordering, not gates.

## Invariants this roadmap must not break (AGENTS.md)

- **Curated, not a firehose.** No raw transcripts or emails are ever stored. Source "packets" are provenance records (harness, session id, content hash, timestamp) — never content. Only extracted, validated insights are stored.
- **Three categories only** (`fact`, `lesson`, `howto`) — preserved for all insight rows.
- **Supersession, not deletion.** No hard deletes anywhere, including imports and "deletes" from source systems (tombstoned via supersession + the redaction step below). Append-only applies to memory *content*; link edges are mutable metadata.

## The gated ingest path (named, so planners build one thing)

Extracted candidates from connectors/ingest/backfill go through **`captureTurns` (`src/capture.ts`)**: validate → **store nothing on validator absence/failure** (fail-closed) → remember.

**B1 extends `captureTurns` to accept plain text + provenance** (not just `{role, text}` turns), so non-turn sources (Gmail items, Drive docs) and backfill use the same path without double-distilling. **B1 migrates `scripts/backfill.ts` onto `captureTurns`**, closing today's gap where backfill stores every candidate unvalidated when no decision endpoint is set (`createDecisionDeps` → `{}`).

**Deliberate exceptions** (documented, not contradictions):
- Explicit `remember` via MCP/REST (human/agent intent; validator failure keeps the memory — existing behavior, `src/remember.ts`).
- E3 import (restored rows are not re-judged; they carry original provenance).

## Workstream A — Retrieval quality (spine; everything depends on this)

### A1. Recall relevance audit
Reproduce the noise complaint as concrete query→result pairs against the real corpus (~292 Pranay-backfill memories + team sessions). Walk the full recall path and document failure modes with root causes: embedding model/dim mismatch, FTS-vs-vector weighting, RRF fusion weights, missing score threshold, judge rerank off/weak, entity scoping too loose/tight.
**Privacy rule:** real-corpus examples are used locally for diagnosis only and are NEVER committed. Any committed failure-mode doc uses synthetic or redacted examples. A3's fixtures are synthetic (fictional company, entities, memories — same pattern as the README demo).
*Done = failure-mode doc (synthetic/redacted examples); each mode has a root cause; synthetic fixture set derived from them.*

### A3. Benchmark harness (built before A2 so the fix is measured)
- **Runner: script (`npm run bench`) on a self-hosted devserver runner** — GitHub-hosted runners cannot reach tailnet embedding/judge endpoints. **Trigger restriction (public repo — fork-PR RCE risk on devserver): bench job triggers on push to main and `workflow_dispatch` ONLY; fork PRs run it only after maintainer approval.**
- **Models: pinned set, recorded in results** (embeddinggemma-300m-qat + the judge model id). Targets are valid only against the pinned set; F2's "reproducible runner" includes model ids + runner spec.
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
- **Link edges:** new table connecting memories. Types: `related`, `derives-from` only — **supersession stays the `memories.superseded_by` column** (single source of truth; no `supersedes` edge type).
- **`captureTurns` extension:** accepts plain text + provenance (see gated ingest path above). **Backfill migration** onto `captureTurns` included in this ticket.
- **Topic map: dropped from v1.** Grouping by entity+category duplicates the existing `memories_scope` index and adds nothing as a recall path. Revisit if a real topic signal emerges.
*Done = a backfilled session produces linked, curated insights in Postgres via `captureTurns` (fail-closed on validator absence), with provenance rows, no raw content stored.*

### B2. Recall integration
Link traversal as a recall path; **supersession handled at query time: following `superseded_by` chains, never traversing superseded nodes, never mutating edges** (re-pointing `derives-from` edges would change what they mean, and mutating them would break append-only); recall results cite the memory they came from.
*Done = a query can surface an answer via a link chain, not just similarity; A3 re-run green with link paths.*

### B3. Dashboard wiki view
Browse memories/links/graph (web has `/api/graph` + memories routes); admin sees curation state — pending extractions, superseded chains, orphan insights. (Admin role exists: People page, `docs/users.md`.)

## Workstream C — Capture breadth (hooks + connectors)

### C1. Live hook auto-capture (extends merged live-memory work)
**Already shipped:** pi inject+capture (`connectors/pi/src/index.ts`), Claude Stop-capture (`connectors/claude/hooks`), both gated via `/api/capture` → `captureTurns`. **C1 scope: opencode live capture** (parity with pi/claude — today opencode only ships sessions) + metrics:
- Capture-precision: judge-accepted candidates rated relevant by a human on a sample ≥ 0.9.
- Latency: the hook returns immediately (capture runs detached); the p95 ≤ 2s budget measures **capture completion** (detached child), measured async.
*Done = a turn in all three harnesses becomes a gated memory in-session; metrics pass. Runs alongside A2.*

### C2. Google Workspace connector (work scope)
- **Auth: one service account with domain-wide delegation** (admin-set-up), NOT per-user keyring OAuth. Per-user OAuth out of scope for v1.
- **Gmail scope unit: named mailboxes (users) + optional label/query filter.** NOT sender-domain filtering (would drop customer/partner email) and NOT the whole Workspace domain (privacy reach decided by accident). **Each mailbox maps to an entity** via per-source config.
- **Work-scope enforcement: explicit scope config, no default = nothing ingests.** `KOSHA_ALLOWED_DOMAINS` remains the *login* gate only (empty = any domain, existing behavior); it is NOT content filtering.
- **This ticket also builds the minimal runtime + config path** (so C2 doesn't depend on D1): the server-side worker (see D1) + a config API/CLI writing scopes to D0's encrypted store. D1 later wraps the same store in a UI.
- Ingests into `captureTurns` (the gated path).
*Done = an explicitly-configured mailbox's items become gated memories under its mapped entity; with no scopes configured, nothing ingests.*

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
- **No Docker socket anywhere** (app or sidecar). **Restore orchestration: a `db-restore` Postgres service pre-declared in compose on another port**, driven by the sidecar's small control API (dashboard → sidecar API → restore). PITR works on a whole cluster; it cannot restore into a database inside the live cluster.
- **Post-restore side instance:** exposed on its port for inspection; export via E3; **cutover is a manual runbook** (dashboard never destroys live data; in-place PITR is runbook-only).
- Retention policy; PITR targets; documented restore recipe incl. DR (offline master-key + creds copy per D0).
- Destination credentials encrypted via D0 (local directory + S3-compatible).

### E2. Dashboard backup settings
Schedule, destination, retention, backup list, restore-to-any-point picker (triggers the sidecar restore above).
*Done = restore drill: seed → backup → mutate → restore-to-side-container → verify. Drill runs on a GitHub-hosted runner (needs Docker, not tailnet).*

### E3. Export/import + append-only guarantee
- Full JSONL/markdown export per entity; import path.
- **Import: keep original UUIDs** (re-keying would break `superseded_by` chains); dedupe on (entity, content_hash) among **active** rows only (a superseded memory with identical text must not block a new active one — requires a new `content_hash` column); never update; re-embed on import; provenance preserved. Import does not re-judge (documented exception).
- **No hard deletes** (contradicts supersede-only): deletions from source systems tombstone via supersession. **Redaction step (admin-only):** a leaked secret or personal data is erased by superseding the memory with a `[redacted]` tombstone — the only erasure mechanism; audit trail verifies provenance on every row. *(Owner's risk decision flagged at spec review: redaction vs accept-no-erasure.)*
- Automates E2's restore drill in CI.
*Chain: E1 → E2 → E3.*

## Workstream F — Proof

### F1. Scale test
Seed 1M memories via a committed synthetic generator **that creates link edges too** (so 1M-scale numbers cover link paths, as F2 implies); run on **devserver** (not omarchy, not GH-hosted); report recall@k, p50/p95 latency, judge throughput against the pinned model set. Honest numbers, published method.

### F2. Publish results
A3 ablation (including link paths, post-B2 re-run) + F1 scale numbers in README with reproducible runner (script + pinned model ids + runner spec). Claim wording: "retrieval quality proven by ablation + scale" — not "best in class".

## Workstream G — Launch

### G1. README/demo refresh
Demo gif, architecture diagram, benchmark numbers (F2), one-command quickstart.

### G2. Listing submissions
PR to Glen-Web-App/best-memory-plugins (the list from the r/LocalLLaMA thread), awesome-lists, refresh pi/claude/opencode marketplace entries. *Depends on F2 (numbers exist).*

### G3. Product Hunt kit
Launch checklist, assets, tagline built on the two proven claims: *company memory that retrieves without noise* + *never loses data, restorable to any point*.

## Dependency chain

```
A1 → A3(scaffold+targets) → A2 → A3(full)
B1 → B2 → B3 ;  A3(full) + B2 → A3 re-run (link paths) → F1 → F2 → {G1, G3} ;  F2 → G2
D0 → C2 → C3 → D1 ;  D0 → E1 → E2 → E3 ;  D0 → D2 ;  A2 → D2
C1 (opencode, alongside A2)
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
- Backfill and connectors are all fail-closed through `captureTurns`; with no scopes configured, nothing ingests (B1/C2).
- Admin configures sources + backups + recall settings entirely from the dashboard (D1/D2/E2); secrets encrypted via D0; offline DR key copy documented.
- Restore-to-side-container drill passes in CI (E2/E3); no hard deletes; redaction tombstones work.
- README publishes ablation + 1M-scale numbers with a reproducible runner (script + model ids + devserver runner) (F2).
- Listed on best-memory-plugins; PH kit ready (G2/G3).