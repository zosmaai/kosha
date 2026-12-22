# ZOS-397 — Async capture: 202 + durable queue

**Date:** 2026-12-22 · **Branch:** `zos-397-async-capture` · **Ticket:** ZOS-397 (last launch-gate blocker)

## Background

Phase 5 (PR zosmaai/kosha#14) measured capture-completion **p95 = 7.4s** against
the roadmap's **2s budget** (per-call 3,969–7,441ms across 16 synthetic turns;
`scripts/capture-metrics.sh`). Spec §C1: "the p95 ≤ 2s budget measures **capture
completion** (detached child), measured async."

Root cause: `POST /api/capture` runs the whole pipeline server-side before
responding — `captureTurns` does distill per chunk (LLM), batched validate
(judge LLM), then `remember` per candidate (dedup judge LLM + embed). The
detached engine child (`connectors/sync.mjs capture --stdin`) awaits that POST,
so its completion time — what §C1 measures — is bounded by three-plus LLM
round-trips. ≤2s is unreachable without moving the LLM work out of the request
path.

The ticket left three options open: async judge (respond 202, judge in
background), batched distill, or a budget redefinition. Phase 5 plan deviation
#2 deliberately kept the gate loud instead of loosening it; this spec is that
follow-up decision.

## Decisions (approved 2026-12-22)

- **Option A: 202 + durable queue.** The route enqueues the raw turns and
  returns 202 immediately; a background worker runs the existing pipeline.
  Chosen because it is the only option that reaches 2s without touching the
  published budget claim: batched distill (Option B) best-cases ~2 LLM
  round-trips ≈ 4s+ and still changes recall-timing semantics; budget
  redefinition (Option C) is a spec change to a published claim and guts the
  gate that just caught a real regression.
- **Semantic shift, stated plainly:** "capture completion" (§C1, detached
  child) now means **durable enqueue**, not judged write. The spec sentence
  stays literally true — the detached child does complete in <2s — but the
  2s number must never be read as "the memory exists 2s after the turn".
  Memories land seconds-to-minutes later, via the worker. This is a product
  trade the user approved with Option A; it is *not* a budget redefinition
  (the gate keeps failing loudly on the same measurement).
- **Failure semantics:** never drop. Worker errors retry via the queue;
  after 5 attempts the row is marked `failed` and stays visible. Curation
  invariant ("unvalidated → source kept for retry") is preserved with the
  queue as the retainer.

## Design

### 1. Queue table (additive DDL)

`src/schema.sql` gains `capture_queue`:

```sql
CREATE TABLE capture_queue (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity      text NOT NULL,
  provenance  jsonb NOT NULL,
  turns       jsonb NOT NULL,
  status      text NOT NULL DEFAULT 'queued',  -- queued | processing | failed
  attempts    integer NOT NULL DEFAULT 0,
  claimed_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
```

The queue is transient machinery, not memory: completed rows are **deleted**
(the memories themselves carry provenance for audit). `failed` rows stay for
inspection. The no-hard-deletes invariant is untouched — it governs `memories`
only.

### 2. Route becomes an enqueue

`web/src/app/api/capture/route.ts` keeps `requireAgent` + `parseCapture`, then
one INSERT and **202 `{queued: id}`**. The old `{stored, rejected, unvalidated}`
body has exactly one consumer — `connectors/sync.mjs` — and it ignores the body
(fail-open), so no client change ships. sync.mjs's 60s timeout becomes dead
weight; only its comment updates. `linkStored` moves into the worker (it needs
the stored IDs, which the route no longer has).

### 3. Worker: instrumentation hook, sequential drain

`web/src/instrumentation.ts` (`register()`, runs once per `next start` process —
no deploy change) starts a ~1s poller calling `drainCaptureQueue()` from a new
`src/capture-queue.ts`. Drain per tick:

1. `SELECT ... WHERE status='queued' OR (status='processing' AND claimed_at < now() - interval '5 minutes') ORDER BY created_at FOR UPDATE SKIP LOCKED` — the stale-`processing` clause re-claims rows orphaned by a worker crash.
2. Claim (status `processing`, `claimed_at=now()`, `attempts+1`). A row
   already at `attempts >= 5` is flipped to `failed` instead of claimed, and
   logged loudly (the gate-loud philosophy of deviation #2 applies to the
   worker too).
3. Run the **existing `captureTurns` unchanged** (distill → validate → remember), then `linkStored` on the stored IDs — both best-effort as today.
4. Success (or `unvalidated`/`rejected` outcomes — those are legitimate
   results, not errors): delete the row.

**One row at a time, never parallel** — the single-slot decision endpoint
(live-memory spec §3 note) forbids concurrency on the LLM path.

### 4. Failure semantics — retry loudly, never drop

Any throw (distill/validate/embed outage, DB error) → the row stays
`processing`; the stale-claim window (§3.1) returns it to the pool after 5
minutes, where the next claim re-increments `attempts` and the ≥5 check above
ends the retries. Validator-outage `unvalidated` is *not* an error path in
`captureTurns` — it returns a count — so the worker treats `unvalidated > 0`
as retryable: status back to `queued` (attempts already incremented at claim)
so an outage retries instead of silently dropping candidates.

### 5. Metrics harness

`scripts/capture-metrics.sh` gains one step between the 16-turn loop and the
candidate dump: poll `capture_queue` until empty (90s cap, fail loudly on
timeout — same discipline as the cleanup trap). Without it the judge-accepted
dump races the worker. The p95 numbers now measure detached-child completion =
enqueue time, which is what §C1 literally says. PR description publishes the
re-measured numbers marked **(self-reported)** with the run linked.

### 6. Tests (TDD)

- `tests/capture-queue.test.ts` (FakeDb, no DB needed): enqueue/insert shape;
  success deletes; throw → attempts++ and re-claim after stale window;
  `unvalidated > 0` → retry; `attempts >= 5` → `failed`, no re-claim.
- Route test: valid capture → 202 + one INSERT; unauthenticated → 401.
- Harness change is shell — verified by the real bench run (devserver, bench
  DB), not unit-tested.

## Out of scope

- Batched distill (Option B) — dominated; cannot reach 2s.
- Budget redefinition (Option C) — changes a published spec claim; not needed.
- MCP `remember` tool — stays synchronous (interactive path; the 2s budget was
  always about capture).
- Queue observability beyond `failed` rows + logs (no admin UI, no metrics
  endpoint).

## Verification

1. `npm test` (root + web workspaces) and `npm run typecheck` green.
2. Real run: deploy to the bench host, `scripts/capture-metrics.sh` against a
   bench-owned DB — p95 ≤ 2000ms gate passes; candidate dump confirms the
   worker's memories land with the run's `session_id`.
3. Heavy LLM run on devserver under tmux via tailnet endpoints; model ids
   probed via `/v1/models`, never assumed (`docs/bench.md`).