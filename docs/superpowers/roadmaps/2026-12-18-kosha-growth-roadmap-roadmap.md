# kosha growth roadmap — implementation phases

> **For agentic workers:** Use /skill:writing-plans to create one detailed implementation plan per phase. Start with Phase 1 and proceed sequentially unless the user explicitly changes the order.

**Goal:** ship kosha as the best fully-open-source, self-hostable, harness-neutral memory tool on PostgreSQL — proven retrieval quality, wiki-in-DB, company-scale connectors, never-lose-data durability — and launch on Product Hunt only after every ticket lands.

**Design Spec:** [`docs/superpowers/specs/2026-12-18-kosha-growth-roadmap-design.md`](../specs/2026-12-18-kosha-growth-roadmap-design.md)

**Planning Strategy:** 11 phases, each independently plan-worthy. The quality spine (Phases 1–2) lands first because everything else amplifies whatever retrieval quality exists. Wiki-in-DB (3–4) and capture breadth (5–6) build on the fixed recall and the extended `captureTurns`. Dashboard (7) wraps what exists. Durability (8–9) is independent. Proof (10) and launch (11) close. Each phase leaves tests/CI green and the product functional.

---

## Phase 1: Recall audit + benchmark scaffold (A1 + A3 scaffold)

**Outcome:** a failure-mode doc with synthetic fixtures, and a bench script (`npm run bench`) that runs ablation arms on a synthetic corpus and reports the target numbers.

**Why now:** A2 cannot be declared done without a measurement tool; A3 must exist before A2 so the fix is measured, not vibes.

**Scope:**
- A1: walk the recall path against the real corpus (locally); document failure modes with root causes; derive a synthetic fixture set (fictional company).
- A3 scaffold: bench script with ablation arms (full / no-judge / FTS-only / vector-only), metrics (recall@k, precision-in-top-k, noise rate, p50/p95 latency), pinned model set, targets derived from A1 baseline (defaults: precision@5 ≥ 0.90, noise ≤ 0.10, recall@5 ≥ 0.80).

**Out of scope:** the actual recall fix (Phase 2); link-path coverage (Phase 4 re-run); scale test (Phase 10).

**Key files/areas likely affected:**
- `src/recall.ts`, `src/llm.ts`, `src/validator.ts`: the recall path under audit.
- `scripts/` (new bench runner): ablation harness.
- `tests/fixtures/` (new synthetic corpus): benchmark data.

**Dependencies:** none (first phase).

**Verification:**
- Failure-mode doc committed with synthetic/redacted examples only (no real corpus data).
- `npm run bench` runs green on the synthetic corpus and prints the metrics.

**Phase boundary health:** no behavior change to recall; existing tests untouched and green.

**Risks:**
- Real-corpus examples leak into the repo → mitigation: privacy rule in spec; fixtures synthetic; committed doc redacted.
- Bench targets set too low/high → mitigation: derive from A1 baseline, defaults are floors not ceilings.

**Context notes:** the audit is diagnostic; resist fixing anything here. The bench must be runnable on devserver (tailnet endpoints) with the pinned model ids recorded.

---

## Phase 2: Recall relevance fix (A2)

**Outcome:** recall meets the Phase-1 targets against the pinned model set.

**Why now:** the spine — every later phase (hooks, connectors, listings) amplifies whatever retrieval quality exists.

**Scope:** implement per root cause from A1: thresholds, weights, query understanding, rerank.

**Out of scope:** link-path recall (Phase 4); settings UI (Phase 7); scale (Phase 10).

**Key files/areas likely affected:**
- `src/recall.ts`, `src/llm.ts`: weights, thresholds, rerank.
- `tests/`: regression tests for the fixed modes.

**Dependencies:** Phase 1 (targets + fixtures).

**Verification:**
- `npm run bench` meets targets against the pinned model set.
- Existing tests green.

**Phase boundary health:** recall improves; no schema changes; product functional.

**Risks:**
- Over-tuning to fixtures → mitigation: keep A1's failure-mode doc as the generalization check; re-run on a held-out synthetic slice.

**Context notes:** the A2 knobs (thresholds, rerank on/off, judge model, entity scoping) must be configurable — Phase 7 exposes them; don't hardcode.

---

## Phase 3: Wiki-in-DB schema + ingest (B1)

**Outcome:** `captureTurns` accepts plain text + provenance with three-way outcome reporting; backfill migrated onto it; link-edge table + `derives-from`/`related` edges emitted; chat-LLM fallback validator built; source packets via `backfilled_files`.

**Why now:** B2's link-chain recall depends on the edges and the single gated path existing; C2 depends on the plain-text extension.

**Scope:**
- `captureTurns` extensions (plain text + chunking; three-way outcome; fallback validator).
- Link-edge table (memory→memory `related`; memory→packet `derives-from`); edge creation rule (cosine ≥ 0.8 same-source `related`; `derives-from` per stored insight).
- Backfill migration onto `captureTurns` (outage files kept for retry).
- `backfilled_files` extended as source-packet provenance.

**Out of scope:** link-traversal recall (Phase 4); topic map (dropped from v1); connectors (Phase 6).

**Key files/areas likely affected:**
- `src/capture.ts`, `src/remember.ts`, `src/validator.ts`: gated path + fallback.
- `src/schema.sql` (migration): link-edge table; `content_hash` column prep for E3.
- `scripts/backfill.ts`: migration.

**Dependencies:** Phase 2 (fixed recall — backfill quality).

**Verification:**
- A backfilled session produces linked insights via `captureTurns`; validator outage stores nothing and keeps files.
- Existing tests green; migration reversible.

**Phase boundary health:** additive schema + migrated backfill; no recall behavior change; tests green.

**Risks:**
- Backfill migration loses outage files → mitigation: three-way outcome + explicit retry test.
- Edge creation rule too loose/noisy → mitigation: cosine threshold from Phase-1 data.

**Context notes:** one write path — `captureTurns` — with `remember`/import as documented exceptions. Keep the firehose invariant: provenance only, never raw content.

---

## Phase 4: Link recall + wiki dashboard (B2 + B3)

**Outcome:** recall can surface answers via link chains (query-time `superseded_by` following); A3 re-run green with link paths; dashboard wiki view (memories/links/graph + curation state).

**Why now:** B2 changes recall, so A3 must re-run before F2 publishes numbers; B3 gives admins curation visibility.

**Scope:**
- B2: link traversal + topic-free link-chain recall; query-time supersession; cite memories in results.
- B3: dashboard browse (memories/links/graph via `/api/graph`); curation state (superseded chains, orphan insights, per-source counts).

**Out of scope:** topic map (v1); connectors (Phase 6).

**Key files/areas likely affected:**
- `src/recall.ts`: link traversal.
- `web/src/app/` (new wiki view): browse + curation.

**Dependencies:** Phase 3 (edges).

**Verification:**
- A query answers via a link chain; A3 re-run green including link paths.
- Dashboard renders graph + curation state.

**Phase boundary health:** recall gains a path (additive); dashboard additive; tests green.

**Risks:**
- Link traversal adds noise → mitigation: A3 re-run gates it; threshold from Phase-1 data.

**Context notes:** supersession is query-time only — never mutate edges (append-only).

---

## Phase 5: Secret store + opencode capture (D0 + C1)

**Outcome:** encrypted secret/config store (D0); opencode live capture parity with pi/claude (C1) with capture-precision + latency metrics.

**Why now:** D0 is the prerequisite for C2/E1/D2; C1 is small and independent of A2's recall (uses the validator).

**Scope:**
- D0: crypto helper + storage table (env master key); DR offline-copy note.
- C1: opencode live capture (parity); capture-precision ≥ 0.9 metric; detached p95 ≤ 2s capture-completion metric.

**Out of scope:** Google connector (Phase 6); dashboard UI (Phase 7).

**Key files/areas likely affected:**
- `src/` (new secret store module).
- `connectors/opencode/kosha-sync.ts`: live capture (today ships sessions only).

**Dependencies:** none (D0 and C1 are independent; C1 can run alongside Phase 2).

**Verification:**
- D0 roundtrip encrypted; no plaintext in DB rows.
- An opencode turn becomes a gated memory in-session; metrics pass.

**Phase boundary health:** additive; existing harnesses untouched; tests green.

**Risks:**
- opencode hook API differs → mitigation: mirror pi's detached-capture pattern.

**Context notes:** D0's master key handling must survive DB loss (offline DR copy documented in E1's recipe later).

---

## Phase 6: Google connector + framework (C2 + C3)

**Outcome:** Gmail/Drive/Docs/Chat connector with named scope units; server-side worker; config API/CLI; adapter registry (declarative, no user code).

**Why now:** capture breadth after the gated path + secret store exist; C2 owns the minimal runtime so D1 can wrap it later.

**Scope:**
- C2: service-account domain-wide delegation; scope units (named mailboxes + label/query; Drive folders; Docs via folder; Chat spaces); explicit config, no default = nothing ingests; worker runtime + config API/CLI writing to D0.
- C3: adapter registry (built-in sessions + google); contributed adapters via PR; source instance = config row, no code.

**Out of scope:** dashboard UI (Phase 7); per-user OAuth (v1); sender-domain filtering.

**Key files/areas likely affected:**
- `connectors/` (new google adapter + worker).
- `src/` (config API/CLI); `docker-compose.yml` (worker service).

**Dependencies:** Phase 3 (captureTurns plain text), Phase 5 (D0).

**Verification:**
- A configured mailbox's items become gated memories under the mapped entity; no scopes configured = nothing ingests.
- Adding a source instance = a config row.

**Phase boundary health:** additive worker service; app untouched; tests green.

**Risks:**
- Domain-wide delegation misconfigured → mitigation: explicit scope validation + loud config errors.
- Worker/app migration race → mitigation: migrations one-shot from app service only.

**Context notes:** "work only" = explicit scopes, not sender domains. `KOSHA_ALLOWED_DOMAINS` stays the login gate.

---

## Phase 7: Dashboard config UIs (D1 + D2)

**Outcome:** admin configures sources (enable/scope/schedule/entity mapping) and recall/judge settings entirely from the dashboard; secrets via D0.

**Why now:** wraps C2's config API and A2's knobs in UI after both exist.

**Scope:**
- D1: data-source config UI (wraps C2's store/API); worker schedule control.
- D2: recall + judge settings UI (thresholds, rerank, judge endpoint/model, entity scoping).

**Out of scope:** backup settings (Phase 9).

**Key files/areas likely affected:**
- `web/src/app/` (new settings pages).

**Dependencies:** Phase 2 (A2 knobs), Phase 5 (D0), Phase 6 (C2 config API).

**Verification:**
- Admin configures a source + recall settings from the UI; secrets encrypted via D0.

**Phase boundary health:** additive UI; APIs unchanged; tests green.

**Risks:**
- UI drifts from config API → mitigation: single source of truth (C2's store).

**Context notes:** admin role exists (People page). No new auth surface.

---

## Phase 8: Backup subsystem (E1)

**Outcome:** WAL-G sidecar + custom `db-restore` image + replication prerequisites + PITR targets; documented restore recipe incl. DR.

**Why now:** durability is independent; E2/E3 build on it.

**Scope:**
- WAL-G sidecar (wal-receive over replication); data volume mounted for base backups.
- Custom `db-restore` image (pgvector + wal-g); marker-file entrypoint; `recovery_target_time`/LSN via marker; creds/master-key handoff.
- Replication prerequisites: pg_hba runbook command; dedicated REPLICATION role; `max_slot_wal_keep_size`; RPO via `archive_timeout`/`pg_switch_wal`.
- Authenticated sidecar control API (compose network only).
- Destination creds encrypted via D0 (local dir + S3-compatible).

**Out of scope:** dashboard backup UI (Phase 9); export/import (Phase 9).

**Key files/areas likely affected:**
- `docker-compose.yml` (sidecar + db-restore services); `src/` (control API); ops docs.

**Dependencies:** Phase 5 (D0).

**Verification:**
- Backup + restore-to-db-restore drill passes (seed → backup → mutate → restore → verify).

**Phase boundary health:** additive compose services; app/db config changes documented; tests green.

**Risks:**
- WAL shipping gaps (low-write DB) → mitigation: `archive_timeout`/periodic `pg_switch_wal`; RPO stated.
- db-restore creds handoff after DB loss → mitigation: D0 offline DR copy.

**Context notes:** no Docker socket anywhere. Restore provisions a NEW container; in-place PITR is runbook-only.

---

## Phase 9: Backup dashboard + export/import (E2 + E3)

**Outcome:** dashboard backup settings (schedule/destination/retention/restore picker); export/import per entity; redaction tombstones; restore drill automated in CI.

**Why now:** completes durability after E1.

**Scope:**
- E2: dashboard backup settings UI; restore-to-any-point picker (drives sidecar).
- E3: JSONL/markdown export per entity; import (keep UUIDs; dedupe on active (entity, content_hash); never update; re-embed); redaction tombstone (active-view erasure; honest limitation documented); drill in CI (GH-hosted).

**Out of scope:** cutover automation (runbook).

**Key files/areas likely affected:**
- `web/src/app/` (backup settings); `scripts/` (export/import); CI workflow.

**Dependencies:** Phase 8 (E1).

**Verification:**
- Restore drill driven from the dashboard passes; import/export roundtrip verified; no hard deletes.

**Phase boundary health:** additive UI + scripts; tests green.

**Risks:**
- Import re-judges restored rows → mitigation: documented exception (no re-judge).
- Redaction confusion with append-only → mitigation: honest limitation documented (active-view only).

**Context notes:** GH-hosted runner for the drill (Docker, not tailnet).

---

## Phase 10: Proof (F1 + F2)

**Outcome:** 1M-memory scale test on devserver; published ablation + scale numbers with reproducible runner.

**Why now:** after A3 re-run (link paths) and B2 — the numbers must cover the recall that ships.

**Scope:**
- F1: synthetic generator (creates link edges); seed 1M on devserver; report recall@k, p50/p95, judge throughput.
- F2: publish in README with runner script + pinned model ids + runner spec.

**Out of scope:** outside-baseline comparison (optional future).

**Key files/areas likely affected:**
- `scripts/` (generator + bench); `README.md` (results).

**Dependencies:** Phase 4 (B2 link paths), Phase 1 (bench).

**Verification:**
- 1M seed + recall numbers produced; runner reproducible on devserver.

**Phase boundary health:** additive scripts/docs; tests green.

**Risks:**
- devserver capacity → mitigation: run on devserver (strong CPU), not omarchy/GH.

**Context notes:** claim wording: "retrieval quality proven by ablation + scale", not "best in class".

---

## Phase 11: Launch (G1 + G2 + G3)

**Outcome:** README/demo refreshed; listed on best-memory-plugins + awesome-lists + marketplace refresh; PH kit ready.

**Why now:** last — launch gate is all tickets done.

**Scope:**
- G1: demo gif, architecture diagram, benchmark numbers (F2), one-command quickstart (chat-LLM fallback validator works out of the box).
- G2: PR to Glen-Web-App/best-memory-plugins; awesome-lists; refresh pi/claude/opencode marketplace entries.
- G3: PH launch checklist, assets, tagline (two proven claims).

**Out of scope:** any launch activity before all tickets land (user's gate).

**Key files/areas likely affected:**
- `README.md`; `docs/`; listing repos (external PRs).

**Dependencies:** Phase 10 (F2 numbers).

**Verification:**
- Quickstart works on a clean install; listings submitted; PH kit complete.

**Phase boundary health:** docs/listings only; product untouched; tests green.

**Risks:**
- Listing PRs rejected → mitigation: follow each repo's contributing guide; best-memory-plugins is the highest-leverage.

**Context notes:** tagline built on the two proven claims: company memory that retrieves without noise + never loses data, restorable to any point.