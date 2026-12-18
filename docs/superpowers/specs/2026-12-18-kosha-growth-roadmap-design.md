# kosha growth roadmap — design

**Date:** 2026-12-18
**Status:** approved design, pending spec review
**Goal:** make kosha the best fully-open-source, self-hostable, harness-neutral memory tool on PostgreSQL — robust enough that an individual or company can manage their entire *work* memory and never lose it. Launch on Product Hunt only after every ticket in this roadmap lands.

## Decisions (from brainstorming, 2026-12-18)

1. **pi-llm-wiki concept → DB-level representation model** (not a file connector). The Karpathy-style curated wiki — sources → atomic insights → pages → topic map, with supersession — implemented in Postgres tables. kosha already has ~60% (entities, categories fact/lesson/howto, supersession, provenance); gaps: link edges, atomic granularity, ingest pipeline, topic map.
2. **Data sources: B + D, company/work focus.** Sessions + Google Workspace (gmail/Drive/Docs/Chat) built-in, plus a connector framework so users define their own sources via the dashboard. Personal-life scope excluded.
3. **Durability bar: C + dashboard-managed backups.** Backup/restore tooling + export/import + append-only (supersede-only, provenance) guarantee, AND a dashboard backup/restore settings UI: schedule, destination, retention, backup list, restore-to-any-point (WAL archiving → PITR).
4. **Benchmark: D (ablation + scale), gated on a retrieval fix.** Current recall returns noise ("random shit all the time" — owner's own diagnosis). Fix relevance first; benchmark proves it afterward.
5. **Hook-based auto-capture: in the pipeline now** (live per-turn hooks, judge-gated). Launch gate = all tickets done.
6. **Scope: engineering + launch tasks** (README/demo, listing submissions incl. best-memory-plugins PR, docs, PH kit).

**Roadmap approach:** quality-first spine — fix recall → wiki-in-DB → capture breadth → durability → proof → launch. Since launch is gated on *all* tickets, phases are dependency ordering, not gates.

## Workstream A — Retrieval quality (spine; everything depends on this)

### A1. Recall relevance audit
Reproduce the noise complaint as concrete query→result pairs against the real corpus (~292 Pranay-backfill memories + team sessions). Walk the full recall path and document failure modes with root causes: embedding model/dim mismatch, FTS-vs-vector weighting, RRF fusion weights, missing score threshold, judge rerank off/weak, entity scoping too loose/tight.
*Done = failure-mode doc with examples; each mode has a root cause.*

### A2. Recall relevance fix
Implement per root cause: thresholds, weights, query understanding, rerank.
*Done = A1's example set passes noise metrics; existing tests green.*

### A3. Benchmark harness
Ablation runner: full pipeline vs no-judge vs FTS-only vs vector-only. Metrics: recall@k, precision-in-top-k, noise rate (A1 examples), p50/p95 latency. Runs in CI on a seeded corpus.
*Gates A2's done-ness; produces F2's numbers.*

## Workstream B — Wiki in DB (Karpathy concept, Postgres-native)

### B1. Schema + ingest pipeline
Link-edge table (memory→memory, typed wikilinks), atomic-insight granularity (insight rows referencing immutable source packets), topic-map materialized view. Ingest pipeline mirroring pi-llm-wiki: source packet → extraction → curated pages → supersession chains. All Postgres, no files.
*Done = a backfilled session produces linked, curated, supersession-chained insights in Postgres.*

### B2. Recall integration
Link traversal and topic-map as recall paths; supersession propagates across links; recall results cite the page/insight they came from.
*Done = a query can surface an answer via a link chain, not just similarity.*

### B3. Dashboard wiki view
Browse pages/topic-map/graph (web has `/api/graph` + memories routes); admin sees curation state — pending extractions, superseded chains, orphan insights.

## Workstream C — Capture breadth (hooks + connectors)

### C1. Live hook auto-capture
Per-turn hooks for pi/claude/opencode: hook captures turn candidates → judge durability-gates → durable memories only. No firehose — the judge decides.
*Done = a turn said in any harness shows up as a gated memory within the session; noise stays at A2's fixed level.*

### C2. Google Workspace connector (work scope)
gmail/Drive/Docs/Chat ingest into the same gated write path. Company/work content only. Reuses existing gog/MCP tooling patterns.

### C3. Connector framework + source config
Source-plugin API so users add their own connectors; C2 is the first reference implementation. Dashboard surface lives in D1.

## Workstream D — Dashboard (configure everything)

### D1. Data-source config UI
"Define what we pull": enable/disable sources, scopes (channels/folders/domains), schedule (on-change vs cron), per-source entity mapping. C2 + C3 plug in here.

### D2. Recall + judge settings UI
Thresholds, rerank on/off, judge endpoint/model, entity scoping — the A2 knobs become admin-configurable, not env-var-only.

## Workstream E — Durability ("never lose the data")

### E1. Backup/restore subsystem
WAL archiving + scheduled `pg_basebackup`, retention policy, point-in-time recovery targets. Documented restore recipe.

### E2. Dashboard backup settings
Schedule, destination, retention, backup list, restore-to-any-point picker.
*Done = restore drill: seed → backup → mutate → PITR restore → verify.*

### E3. Export/import + append-only guarantee
Full JSONL/markdown export per entity, import path, soft-delete + audit-trail verification (supersede-only, provenance on every row). Automates E2's restore drill in CI.

## Workstream F — Proof

### F1. Scale test
Seed 1M memories; report recall@k, p50/p95 latency, judge throughput. Honest numbers, published method.

### F2. Publish results
A3 ablation + F1 scale numbers in README with reproducible runner. *This is the "prove ours retrieves best" artifact.*

## Workstream G — Launch

### G1. README/demo refresh
Demo gif, architecture diagram, benchmark numbers (F2), one-command quickstart.

### G2. Listing submissions
PR to Glen-Web-App/best-memory-plugins (the list from the r/LocalLLaMA thread), awesome-lists, refresh pi/claude/opencode marketplace entries.

### G3. Product Hunt kit
Launch checklist, assets, tagline built on the two proven claims: *company memory that retrieves without noise* + *never loses data, restorable to any point*.

## Dependency chain

```
A1 → A2 → A3 ─┬→ C1 (hooks judged on fixed recall)
              ├→ D2 (settings expose fixed knobs)
              └→ F1 → F2 → G1/G3
B1 → B2 → B3
C3 → D1 ; C2 → C3 (reference impl)
E1 → E2 ; E3 (independent)
G2 (independent, after F2 numbers exist)
```

Parallelizable: A with B; C with B; E independent of all.

## Out of scope

- Personal-life memory (Q2: company/work only).
- Multi-node/HA replication (Q3: single-box tailnet product).
- Graph database / Dolt backends (PostgreSQL is the constraint).
- Any launch activity before all tickets land (user's gate).

## Success criteria

- Recall on the real corpus passes A1's noise examples (A2 + A3 metrics).
- A query can be answered via a wiki link chain (B2).
- A turn in pi/claude/opencode becomes a judge-gated memory in-session (C1).
- Admin configures sources + backups + recall settings entirely from the dashboard (D1/D2/E2).
- Restore-to-any-point drill passes in CI (E2/E3).
- README publishes ablation + 1M-scale numbers with a reproducible runner (F2).
- Listed on best-memory-plugins; PH kit ready (G2/G3).