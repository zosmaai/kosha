# ZOS-396 — Discriminative reranker: restore the precision@5 bench floor

**Date:** 2026-12-22 · **Branch:** `zos-396-discriminative-reranker` · **Ticket:** ZOS-396 (Backlog → In Progress)

## Background

The A3 bench dropped the precision@5 hard gate on 2026-12-19 (comment block in
`scripts/bench.ts`). Two causes:

1. **Fixture ceiling.** The 16 tuning queries carry relevant sets of 1–4 memories
   (23 labels), and under the non-discriminative rubric noise filled full 5-hit
   windows, so mean precision@5 could not exceed ~0.29 (measured slice 0.288 =
   the ceiling). The cap is conditional, not structural: `precisionInTopK`
   divides by window length, so a discriminative rubric that shrinks windows
   lifts it — but size-1 relevant sets still leave precision@5 coarse and
   recall@5 no headroom, so the relevant sets need enlarging too (the ticket's
   own hint).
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
- **Fixture:** relabel existing memories into larger relevant sets where a
  truthful second label exists; add bounded new fixture memories where it does
  not (ticket-sanctioned: "a real precision floor may need a larger
  relevant-set fixture").
- **Floor number:** measure-then-pin — run the bench on devserver, then pin
  `precision@5` at measured-minus-margin rather than guessing.

## Design

### 1. Rubric (`src/reranker.ts`)

New `RUBRIC`, same 5 levels, axis = whether the memory contains the knowledge
the query asks for:

```
0  irrelevant — contains nothing the query asks for
1  topically related — shares the query's subject, contains none of the asked-for knowledge
2  partial — contains some of the asked-for knowledge
3  direct — contains the asked-for knowledge in full
4  exact — this is precisely the knowledge the query asks for
```

Level 2 must not carry an "or useful context" clause: that wording is exactly
what let topical noise score ≥2 under the old rubric, and `minScore=2` cuts at
the 1↔2 seam. The boundary guidance below is the single source of truth for
that seam.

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

- Enlarge the **16 tuning queries'** relevant sets from mostly-1 to 2–4
  memories. Preference order per query: (1) relabel an existing memory that
  genuinely contains the asked-for knowledge (e.g. q14's second label is m03 —
  "watch the canary for ten minutes" contains the 600-second default);
  (2) add a new fixture memory that truthfully answers the query, bounded to
  the queries with no truthful existing second label (q1, q3, q4, q5, q8, q9,
  q11, q13, q15, q16 — verified against all 31 memories). Labels stay truthful:
  a memory is relevant iff it contains knowledge the query asks for — not
  because it shares words. Every added label and every new memory gets a
  one-line justification (which knowledge it contains) listed in the plan doc,
  so a reviewer can audit without re-deriving.
- **Fix two fixture entries the containment rubric cannot separate** (found in
  spec review): q14 labels m28 relevant and m29 noise, but m29 is
  byte-identical to m28 — no rubric can score identical text differently. And
  q15's noise m30 ("headquarters is in Berlin") directly answers the query
  while m31 ("moved to Lisbon") is relevant — containment has no recency axis.
  Resolution for both: supersede the stale duplicate (m29 superseded_by m28
  after rewording m29 to an older distinct value, e.g. a 300-second default;
  m30 superseded_by m31). Superseded memories never surface (the bench's leak
  check guards this), so the noise lists stay unchanged and the vacuous labels
  are harmless. Constraint: `seed()` resolves `superseded_by` by **content
  match** (`SELECT id FROM memories WHERE content = $5`), so a superseded
  memory must have distinct content from its target or seeding errors on a
  multi-row subquery — rewording m29 is required, not cosmetic.
- Held-out split preserved positionally: queries 1–16 tuning, 17–21 held out,
  encoded as `HELD_OUT_FROM` (below) — the split is not documented anywhere in
  `scripts/bench.ts` today.
- **Why expansion still matters after the rubric fix:** the ~0.29 cap was an
  artifact of the non-discriminative state — noise filled full 5-hit windows,
  and `precisionInTopK` divides by window length. Once the rubric is
  discriminative and `minScore=2` filters noise, windows shrink and precision is
  no longer capped that way. Size-1 relevant sets still make precision@5 coarse
  (1.0 or 0.2 per query) and leave recall@5 no headroom; sets of 2–4 make both
  gates measure realistic multi-fact behavior.
- `tests/bench-corpus.test.ts` invariants must keep passing (unique ids, known
  entities/categories, disjoint relevant/noise, superseded memories point at
  active ones — updated rule, see Testing), plus one new structural assertion:
  every tuning query (indices 0–15) has `relevant.length >= 2`. That guards the
  relabel itself, which is the quantity the expansion is for — not a derived
  ceiling figure.

### 3. Bench floor + separation check (`scripts/bench.ts`)

- **Baseline diagnosis first:** before touching the rubric, run the bench once
  with score capture (below) on the *current* rubric. This quantifies the
  inversion (mean score of noise hits vs relevant hits, per arm) and gives a
  before/after number proving the rewrite worked. Recorded in the plan doc and
  the commit message; not committed as code.
- **Capture scores:** extend the existing `countedRerank` wrapper (which already
  counts failures per arm) to also record, per query, each scored hit's
  fixture-id → score for the full arm. No extra judge calls.
- **Held-out separation:** computed over the **captured pool scores** (pre-
  `minScore`-filter — that is what `countedRerank` sees, so noise scores stay
  observable even when the rubric works). Pool all scored hits across the
  held-out queries by label (relevant-labeled vs noise-labeled, by fixture id);
  gate: mean(relevant scores) > mean(noise scores), strictly. Labels are
  per-query (a memory can be noise on one query and relevant on another); the
  pool keys on (query, label), never on memory id alone. If either side is
  empty across all held-out queries, the gate fails — separation that cannot be
  observed is not separation. The recall@5 and noise floors already enforce the
  score zones functionally; this gate is the ticket's explicit acceptance
  criterion on top of them. Per-query separation prints in the report (tuning
  queries included, informational) so a single bad query is visible, not
  averaged away.
- **Split encoding:** the tuning/held-out split lives nowhere in code today.
  Add `export const HELD_OUT_FROM = 16` to `scripts/bench-metrics.ts` (queries
  at index ≥ 16 are held out) — there, not in `scripts/bench.ts`, so
  `tests/bench-corpus.test.ts` can consume it without importing the bench's
  full dependency graph. Single source shared by the separation gate and the
  fixture test.
- **Precision floor:** the gated quantity is the existing full-arm mean over
  all 21 queries (same as the recall and noise gates — no separate slice).
  After the measurement run, add `precisionAtK` to `TARGETS` at
  measured-minus-0.05 (rounded down to a 0.05 step) and enforce it in
  `gateMisses` alongside recall and noise; keep print/gate/report naming
  consistent (`precisionAtK` in `TARGETS`, `precisionInTopK` in arm reports —
  do not rename the report field). Anti-flake: pin only after **two consecutive
  passing bench runs** (the decision model is stochastic; one passing run proves
  nothing). "Passing" for the pinning runs means the gates that exist at that
  point: recall@5 ≥ 0.8, noise ≤ 0.25, held-out separation > 0 — precision@5 is
  measured, not gated, until pinned. If the two runs disagree by more than the
  margin, widen the margin rather than pinning a flaky floor.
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
endpoint probe already fails the run on a dead judge. Score capture must guard
on arm name ("full" only) and must not touch `uuidToFixture` during the
pre-seed endpoint probe (TDZ).

### Testing

- `tests/reranker.test.ts`: update the expected `criteria` array; assert the
  instructions contain the containment-axis line and still name the query only
  (hit text stays out of instructions).
- Extend existing `tests/bench-metrics.test.ts` with the separation-mean logic
  (pool-by-label, empty-side-fails rule) on a small synthetic input —
  bench-metrics is pure and testable without a DB.
- `tests/bench-corpus.test.ts`: keep passing with one invariant update — the
  supersede rule becomes "every superseded memory points at an active one and
  no superseded memory is labeled relevant" (was: exactly one superseded
  memory), since m29 and m30 join m06 as superseded. Add the structural
  assertion from §2 (every tuning query has `relevant.length >= 2`) and assert
  the held-out split against `HELD_OUT_FROM` from `scripts/bench-metrics.ts`.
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
- New fixture memories beyond the bounded set in §2 (only the ten queries with
  no truthful existing second label may gain one each).
- New entities or edges (relabel + bounded memories only).
- Launch submissions (gate decision: launch waits on ZOS-396 + ZOS-397).