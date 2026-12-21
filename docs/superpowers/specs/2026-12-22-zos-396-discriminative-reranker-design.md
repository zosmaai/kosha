# ZOS-396 — Discriminative reranker: restore the precision@5 bench floor

**Date:** 2026-12-22 · **Branch:** `zos-396-discriminative-reranker` · **Ticket:** ZOS-396 (Backlog → In Progress)

## Background

The A3 bench dropped the precision@5 hard gate on 2026-12-19 (comment block in
`scripts/bench.ts`). Two causes:

1. **Fixture ceiling.** The 16 tuning queries carry relevant sets of 1–4 memories
   (23 labels), so mean precision@5 cannot exceed ~0.29; the measured slice
   precision 0.288 was exactly the ceiling.
2. **Non-discriminative rubric.** The decision model scores noise memories at or
   above relevant ones, so the `minScore` knob cannot shrink the window.

Root cause of (2) is visible in `src/reranker.ts`: the rubric's axis is *lexical
overlap* — level 0 is "no lexical overlap". A relevant memory phrased differently
from the query therefore scores 0–1, while a topically overlapping noise memory
scores ≥2 ("topic overlap but different knowledge" → "useful context"). That is
the inversion the ticket describes.

Ticket scope (authoritative wording): extend the reranker rubric so noise
(levels 0–1) scores strictly below relevant (2–4) on held-out queries, not just
on the fixture; re-enable a precision@5 floor in `scripts/bench.ts` `TARGETS`
once the rubric is discriminative; keep in mind a real precision floor may need
a larger relevant-set fixture.

## Decisions (approved 2026-12-22)

- **Rubric:** rewrite the axis from lexical overlap to knowledge containment;
  keep the 5-level 0–4 scale (contract with `recallMinScore` validation in
  `src/config.ts` / `src/settings.ts` and the bench's 0–4 check).
- **Fixture:** relabel existing memories into larger relevant sets (no new
  memories unless relabeling cannot lift the ceiling above the pinned floor).
- **Floor number:** measure-then-pin — run the bench on devserver, then pin
  `precision@5` at measured-minus-margin rather than guessing.

## Design

### 1. Rubric (`src/reranker.ts`)

New `RUBRIC`, same 5 levels, axis = whether the memory contains the knowledge
the query asks for:

```
0  irrelevant — no connection to what the query asks
1  topically related, but does not contain the asked-for knowledge
2  contains part of the asked-for knowledge, or useful context for answering it
3  directly answers the query
4  this is the thing being asked for
```

Instructions gain a two-step decision procedure and boundary guidance at the
seam that `minScore=2` actually cuts (1 vs 2):

1. Identify the knowledge the query asks for.
2. Check whether this memory contains that knowledge.

Plus: topical similarity alone is not relevance; shared wording must neither
raise nor lower the score; if the memory contains *any* of the asked-for
knowledge it is ≥2, if it contains none and only shares the subject it is ≤1.

Unchanged: one `decide()` call, one score question per hit, hit text travels in
state only (capped at `RERANK_TEXT_CAP`), ties keep RRF order, the reranker
never filters (recall applies `minScore`), and the degrade-safe contract — a
failed decision call keeps RRF order (`src/recall.ts`).

### 2. Fixture (`tests/fixtures/bench-corpus.json`)

- Enlarge the **16 tuning queries'** relevant sets from mostly-1 to 2–4 memories
  by relabeling existing memories that genuinely answer the query. Labels stay
  truthful: a memory is relevant iff it contains knowledge the query asks for —
  not because it shares words. Every added label gets a one-line justification
  (which knowledge the memory contains) listed in the plan doc, so a reviewer
  can audit each relabel without re-deriving it.
- Held-out split preserved positionally: queries 1–16 tuning, 17–21 held out
  (the split `scripts/bench.ts` already documents).
- Noise lists unchanged. No new memories, entities, or edges unless relabeling
  cannot lift the tuning ceiling above the pinned floor.
- Expected tuning ceiling after relabel: ~0.5 (mean of min(|relevant|,5)/5 for
  sets of size 2–4), versus ~0.29 today.
- `tests/bench-corpus.test.ts` invariants must keep passing (unique ids, known
  entities/categories, disjoint relevant/noise, one superseded memory).

### 3. Bench floor + separation check (`scripts/bench.ts`)

- **Baseline diagnosis first:** before touching the rubric, run the bench once
  with score capture (below) on the *current* rubric. This quantifies the
  inversion (mean score of noise hits vs relevant hits, per arm) and gives a
  before/after number proving the rewrite worked. Recorded in the plan doc and
  the commit message; not committed as code.
- **Capture scores:** extend the existing `countedRerank` wrapper (which already
  counts failures per arm) to also record, per query, each scored hit's
  fixture-id → score for the full arm. No extra judge calls.
- **Held-out separation:** for the held-out queries (17–21), compute mean score
  of relevant-labeled top-K hits vs mean score of noise-labeled top-K hits
  (queries contributing no labeled hit on one side are skipped). Gate:
  mean relevant > mean noise, strictly. This is the ticket's acceptance
  criterion, verifiable in the same run that checks the floors. Per-query
  separation prints in the report (tuning queries included, informational) so
  a single bad query is visible, not averaged away.
- **Precision floor:** after the measurement run, add `precisionAtK` to
  `TARGETS` at measured-minus-0.05 (rounded down to a 0.05 step) and enforce it
  in `gateMisses` alongside recall and noise. Anti-flake: pin only after **two
  consecutive passing bench runs** (the decision model is stochastic; one
  passing run proves nothing). If the two runs disagree by more than the margin,
  widen the margin rather than pinning a flaky floor.
- Replace the 2026-12-19 drop-rationale comment block with a short restoration
  note (date, ticket, what changed).
- Update published numbers: `README.md` Benchmarks section and `docs/bench.md`
  method/numbers, marked **(self-reported)** with a link to the run
  (best-memory-plugins CONTRIBUTING rule).

### Error handling

No change to the degrade-safe contract. Rerank failure → RRF order
(`src/recall.ts`); `minScore` filtering stays in recall; the bench still probes
both endpoints up front and counts embed/rerank failures per arm. A decision
endpoint that is down must not silently pass the new gates — the existing
endpoint probe already fails the run on a dead judge.

### Testing

- `tests/reranker.test.ts`: update the expected `criteria` array; assert the
  instructions contain the containment-axis line and still name the query only
  (hit text stays out of instructions).
- `tests/bench-metrics.test.ts` / new: unit-test the separation mean (skip
  rules) with a small synthetic input — bench-metrics is pure and testable
  without a DB.
- `tests/bench-corpus.test.ts`: keep passing as-is; add an assertion that the
  tuning ceiling (mean min(|relevant|,5)/5 over queries 1–16) is ≥ 0.45, so a
  future relabel-down cannot silently re-cap the gate.
- `npm test` + `npm run typecheck` green at every commit (fresh worktree:
  `npm ci` once, then `npm run build -w web` before typecheck).
- Full acceptance: devserver bench run (tmux, `kosha_bench`, probe
  `/v1/models` first, model ids never assumed) shows the full arm meeting
  recall@5 ≥ 0.8, noise ≤ 0.25, precision@5 ≥ pinned floor, and held-out
  separation strictly positive.

## Out of scope

- ZOS-397 (capture latency) and ZOS-398/399.
- Pairwise/listwise judge calls, second-stage discriminators, rubric-level
  count changes (rejected: scale contract).
- New fixture memories unless the ceiling fallback triggers.
- Launch submissions (gate decision: launch waits on ZOS-396 + ZOS-397).