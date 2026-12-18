# kosha growth roadmap — design

**Date:** 2026-12-18
**Status:** approved design, pending spec review (rev 2 — spec-review fixes applied)
**Goal:** make kosha the best fully-open-source, self-hostable, harness-neutral memory tool on PostgreSQL — robust enough that an individual or company can manage their entire *work* memory and never lose it. Launch on Product Hunt only after every ticket in this roadmap lands.

## Decisions (from brainstorming, 2026-12-18)

1. **pi-llm-wiki concept → DB-level representation model** (not a file connector). The Karpathy-style curated wiki — sources → atomic insights → links → topic map, with supersession — implemented in Postgres tables. kosha already has ~60% (entities, categories fact/lesson/howto, supersession, provenance); gaps: link edges, ingest pipeline, topic map.
2. **Data sources: B + D, company/work focus.** Sessions + Google Workspace (gmail/Drive/Docs/Chat) built-in, plus a connector framework so users configure their own sources via the dashboard. Personal-life scope excluded.
3. **Durability bar: C + dashboard-managed backups.** Backup/restore tooling + export/import + append-only (supersede-only, provenance) guarantee, AND a dashboard backup/restore settings UI: schedule, destination, retention, backup list, restore-to-any-point (WAL archiving → PITR).
4. **Benchmark: D (ablation + scale), gated on a retrieval fix.** Current recall returns noise ("random shit all the time" — owner's own diagnosis). Fix relevance first; benchmark proves it afterward. The published claim is "retrieval quality, proven by ablation + scale" — *not* "best in class" unless an outside baseline is added later.
5. **Hook-based auto-capture: in the pipeline now** (live per-turn hooks, judge-gated). Builds on the merged live-memory spec (`2026-12-17-kosha-live-memory-design.md`): Claude Stop-capture + inject already ship; this extends coverage and adds gating + metrics. Launch gate = all tickets done.
6. **Scope: engineering + launch tasks** (README/demo, listing submissions incl. best-memory-plugins PR, docs, PH kit).

**Roadmap approach:** quality-first spine — fix recall → wiki-in-DB → capture breadth → durability → proof → launch. Since launch is gated on *all* tickets, phases are dependency ordering, not gates.

## Invariants this roadmap must not break (AGENTS.md)

- **Curated, not a firehose.** No raw transcripts or emails are ever stored. Source "packets" are provenance records (harness, session id, content hash, timestamp) — never content. Only extracted, judge-gated insights are stored.
- **Three categories only** (`fact`, `lesson`, `howto`) — preserved for all insight rows.
- **Supersession, not deletion.** No hard deletes anywhere, including imports and "deletes" from source systems (tombstoned via supersession).

## Workstream A — Retrieval quality (spine; everything depends on this)

### A1. Recall relevance audit
Reproduce the noise complaint as concrete query→result pairs against the real corpus (~292 Pranay-backfill memories + team sessions). Walk the full recall path and document failure modes with root causes: embedding model/dim mismatch, FTS-vs-vector weighting, RRF fusion weights, missing score threshold, judge rerank off/weak, entity scoping too loose/tight.
**Privacy rule:** real-corpus examples are used locally for diagnosis only and are NEVER committed. A3's fixtures are synthetic (fictional company, entities, memories — same pattern as the README demo).
*Done = failure-mode doc with examples; each mode has a root cause; synthetic fixture set derived from them.*

### A3. Benchmark harness (built before A2 so the fix is measured)
Ablation runner: full pipeline vs no-judge vs FTS-only vs vector-only. Metrics: recall@k, precision-in-top-k, noise rate (A1 synthetic examples), p50/p95 latency. Runs in CI on a synthetic seeded corpus. Must cover link-traversal recall paths once B2 lands (A3 re-run after B2; F2's published numbers come from a run that includes them).
*Done = CI job green on synthetic corpus; target numbers derived from A1 baseline (defaults: precision@5 ≥ 0.90, noise ≤ 0.10, recall@5 ≥ 0.80).*

### A2. Recall relevance fix
Implement per root cause: thresholds, weights, query understanding, rerank.
*Done = meets A3's targets (defaults above, or A1-derived equivalents); existing tests green.*

**Chain: A1 → A3 (scaffold + targets) → A2 → A3 (full ablation).**

## Workstream B — Wiki in DB (Karpathy concept, Postgres-native)

### B1. Schema + ingest pipeline
- **Atomic insights = rows in the existing `memories` table** (categories fact/lesson/howto preserved). No new insight table.
- **Link edges:** new table connecting memories (typed wikilinks: related/supersedes/derives-from).
- **Topic map:** deterministic materialized view grouping memories by entity/type/category/tags. No LLM topic placement in v1 (out of scope).
- **Source packets:** provenance records only (harness, session id, content hash, timestamp) — per the firehose invariant. Ingest pipeline: source packet → extraction → candidate insights → **the single gated write path** (today's remember+judge). C1 and C2 feed the same path; there is exactly one write path in the system.
*Done = a backfilled session produces linked, curated, supersession-chained insights in Postgres with provenance rows, no raw content stored.*

### B2. Recall integration
Link traversal and topic-map as recall paths; **supersession propagation = links re-pointed to the superseding memory** (recall never traverses superseded nodes); recall results cite the memory/insight they came from.
*Done = a query can surface an answer via a link chain, not just similarity; A3 re-run green with link paths.*

### B3. Dashboard wiki view
Browse memories/links/topic-map/graph (web has `/api/graph` + memories routes); admin sees curation state — pending extractions, superseded chains, orphan insights. (Admin role exists: People page, `docs/users.md`.)

## Workstream C — Capture breadth (hooks + connectors)

### C1. Live hook auto-capture (extends merged live-memory work)
Claude Stop-capture + inject already ship (`connectors/claude/hooks`). C1 extends hooks to **pi and opencode**, and adds **judge durability-gating** to captured turns. Capture is async/non-blocking.
*Done = a turn in any of the three harnesses becomes a judge-gated memory in-session. Capture-precision metric: judge-accepted candidates rated relevant by a human on a sample ≥ 0.9. Latency budget: judge call async, p95 ≤ 2s, never blocks the turn.*

### C2. Google Workspace connector (work scope)
- **Auth: one service account with domain-wide delegation** (admin-set-up), NOT per-user keyring OAuth (which can't move between machines). Per-user OAuth is out of scope for v1.
- **"Work only" enforcement:** `KOSHA_ALLOWED_DOMAINS` + per-source scope config in D1 (which channels/folders/domains).
- Ingests into the same single gated write path (C1's).
*Done = an allowed-domain Gmail/Drive/Docs/Chat item becomes a gated memory; personal-domain content refused.*

### C3. Connector framework + source config
- **Shape: declarative, not user-uploaded code.** An adapter registry: built-in adapters (sessions, google) plus contributed adapters added via PR. Users configure adapters declaratively from the dashboard (D1); they do not write or upload code (no code-execution surface).
*Done = adding a built-in adapter requires code (PR); adding a source instance requires only dashboard config.*

## Workstream D — Dashboard (configure everything)

### D1. Data-source config UI
"Define what we pull": enable/disable sources, scopes (channels/folders/domains), schedule (on-change vs cron), per-source entity mapping. C2 + C3 adapters plug in here.
**Runtime:** connector runs as a scheduled worker inside the server container (extends `connectors/sync.mjs`); schedule state persisted in DB.
**Secrets:** connector credentials stored encrypted in DB (env master key), never in config files.

### D2. Recall + judge settings UI
Thresholds, rerank on/off, judge endpoint/model, entity scoping — the A2 knobs become admin-configurable, not env-var-only. Judge credentials encrypted like D1's.

## Workstream E — Durability ("never lose the data")

### E1. Backup/restore subsystem
- **Supported deployment: self-hosted Postgres only** (the compose `pgvector` image). Managed Postgres (RDS/Neon) unsupported in v1 — documented.
- WAL archiving + scheduled `pg_basebackup`; retention policy; PITR targets.
- **Destinations: local directory + S3-compatible.** Destination credentials encrypted in DB (env master key, same as D1).
- Documented restore recipe.

### E2. Dashboard backup settings
Schedule, destination, retention, backup list, restore-to-any-point picker.
**Restore semantics: restore to a NEW instance / side database** (dashboard-driven, safe, no post-target writes lost). In-place PITR is a manual runbook only — the dashboard never destroys live data.
*Done = restore drill: seed → backup → mutate → restore-to-side-DB → verify.*

### E3. Export/import + append-only guarantee
- Full JSONL/markdown export per entity; import path.
- **Import: upsert by natural key (entity + content hash), re-embed on import, supersession chains preserved via provenance.**
- **No soft-delete** (would contradict supersede-only): deletions from source systems tombstone via supersession; audit trail verifies provenance on every row.
- Automates E2's restore drill in CI.
*Chain: E1 → E2 → E3.*

## Workstream F — Proof

### F1. Scale test
Seed 1M memories via a committed synthetic generator; run on **devserver** (not omarchy); report recall@k, p50/p95 latency, judge throughput. Honest numbers, published method.

### F2. Publish results
A3 ablation (including link paths, post-B2 re-run) + F1 scale numbers in README with reproducible runner. Claim wording: "retrieval quality proven by ablation + scale" — not "best in class".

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
B1 → B2 → B3
A3(full) + B2 → [A3 re-run incl. link paths] → F1 → F2 → {G1, G3}
F2 → G2
C1 (after A2: hooks judged on fixed recall)
C2 → C3 → D1 ; C1 → C2 (same gated path)
A2 → D2
E1 → E2 → E3
```

Parallelizable: A with B; E independent of all; C1/C2 with B.

## Out of scope

- Personal-life memory (Q2: company/work only).
- Multi-node/HA replication; in-place dashboard PITR (Q3: single-box tailnet product).
- Graph database / Dolt backends (PostgreSQL is the constraint).
- Managed Postgres support (v1); per-user Google OAuth (v1); user-uploaded connector code (never — security).
- LLM topic placement for the topic map (v1 is deterministic grouping).
- Outside-baseline comparison for the "best" claim (optional future work).
- Any launch activity before all tickets land (user's gate).

## Success criteria

- Recall on synthetic fixtures meets A3 targets (A2 + A3 metrics); real-corpus examples never committed.
- A query can be answered via a wiki link chain (B2), and A3's published numbers include link paths.
- A turn in pi/claude/opencode becomes a judge-gated memory in-session; capture-precision ≥ 0.9 (C1).
- An allowed-domain Gmail item becomes a gated memory; personal domains refused (C2).
- Admin configures sources + backups + recall settings entirely from the dashboard (D1/D2/E2); secrets encrypted at rest.
- Restore-to-side-DB drill passes in CI (E2/E3); no hard deletes anywhere.
- README publishes ablation + 1M-scale numbers with a reproducible runner, run on devserver (F2).
- Listed on best-memory-plugins; PH kit ready (G2/G3).