# Recall audit — failure modes and root causes (ZOS-375 / Phase 1)

Date: 2026-12-19 · Corpus: devserver company-brain, 38,289 memories (34,344 active / 3,945 superseded), entities: 6 · Models: embeddings embeddinggemma-2 (dim 768), judge yan2026--drex-max-v1 at the decision endpoint (drex service, `/v1` base)

## Method

Walked `recall()` (hybrid vector + FTS, RRF k=60, no threshold) against the live corpus with `scripts/audit-recall.ts` over 28 hand-picked coverage queries — 6 entity-scoped, 5 same-topic, 5 paraphrased policy/how-to, 4 lexical-token, 4 staleness-topic, 4 baseline/generic — twice: without reranker (mirrors the shipped MCP path) and with the decision-endpoint reranker. Classification used the rerank rubric levels (`src/reranker.ts`). Raw pairs stayed local (`/tmp`); this doc carries only aggregate findings and synthetic examples from the bench fixture.

## Baseline numbers (sample, n=28)

| arm | recall@5 | precision@5 | noise share |
|---|---|---|---|
| no-rerank (MCP path) | n/a † | 0.44 (62/140) | 0.24 @5 · 0.34 @10 |
| with rerank | identical | identical | identical |

† recall@5 needs exhaustive relevance labels, which a 28-query sample cannot supply. Substitute: a directly-relevant memory appeared in top-3 for 23/28 queries, top-5 for 25/28, top-10 for 26/28 (the two misses: one lexical-token query, one query with no matching memory in the corpus). Rerank arm: 0/28 reorders — the walk's rerank calls aborted at the 3s default decision timeout (a 20-hit judge call takes ~4s) and recall silently fell back to RRF order; a direct 10-hit probe returned the same score for every hit (see failure mode 2).

## Failure modes

| # | Mode | Root cause (evidence) | Synthetic example (fixture id) | Phase 2 knob |
|---|---|---|---|---|
| 1 | Judge rerank off on the primary path | `web/src/lib/mcp-tools.ts:75` calls `recall({ db, embed })` — no reranker; the REST path wires one | q1 returns m27/m02 (topic-overlap noise) unfiltered | Wire reranker into MCP recall |
| 2 | Judge rerank cannot change order | Two mechanisms, both observed: (a) the 3s default decision timeout aborts the 20-question judge call (~4s) and recall() silently falls back to RRF order (audit walk only — the bench sets a 60s decision timeout explicitly); (b) the judge returned an identical score for all hits of a real 10-hit set (probe) — even a successful rerank never reorders | — (infra, not fixture-trappable) | Calibrate/replace the judge model; raise the decision-timeout default |
| 3 | No score threshold | `src/recall.ts` returns all hits regardless of score; a query with no matching memory still returned 10 confident-looking hits (audit: 0 relevant, 9 noise + 1 partial in top-10) | q16 (thin coverage: one defensible answer, topical junk returned) | Threshold |
| 4 | FTS/vector weighting | RRF equal-weight k=60 (`src/rrf.ts`); alphanumeric tokens rank fine (ticket-id and version-string queries put the exact memory top-1), but an underscore-joined raw identifier missed entirely (true memory outside top-10, 10 noise hits); paraphrased answers are found but ranked lexically (policy answer at 4/10 behind token matches) | q5 (m15 token HBN-4412) / q4 (m14 paraphrase) / q14 (m28 underscore token) | Fusion weights / tokenizer |
| 5 | Silent FTS-only degradation | `src/recall.ts:66-80` swallows embed errors — not observed in this sample: embed and rerank probes passed before the walks, no query degraded | — | Fail loudly / metric |
| 6 | Entity scoping | Works: 6/6 scoped queries returned only the target entity. Within-entity dilution observed: on a busy profile, path/location facts crowded the answer (worst query 2 relevant / 8 noise) | q2 (entity-scoped) | Within-entity ranking |
| 7 | Stale/superseded leakage | Status filter holds in walks: 0/261 unique hits superseded (verified by id) | m06 never returned | — |
| 8 | Exact-duplicate memories | 4,592 redundant rows (13.4% of active); a duplicate pair occupied top-10 slots in 19/28 queries, burning slots the answer could use | q14 (m28/m29 identical pair) | Dedup on the remember side |
| 9 | Conflicting active memories | Historical vs current values for the same fact both active with no recency tiebreak and no supersession link (audit: a table-count query returned two different counts at ranks 1-3) | q15 (m30/m31) | Recency tiebreak / supersession hygiene |

## Fixture derivation

Synthetic examples derive from real failure patterns observed in the audit, rewritten for the fictional company in `tests/fixtures/bench-corpus.json`. Mapping: mode 3 → q16 (thin-coverage trap; the integrity test requires non-empty `relevant`, so a pure zero-match query is not expressible — thin coverage is the measurable proxy), mode 4 → q14 (underscore identifier; existing q5 covers alphanumeric tokens), mode 8 → m28/m29 identical pair via q14, mode 9 → m30/m31 conflicting active values via q15. Modes 1-2 are wiring/infra facts the fixture cannot trap; modes 6-7 were already covered (q2, m06/q1) and needed no addition.

## Implications for Phase 2 / A3

- Default targets (precision@5 ≥ 0.90, noise ≤ 0.10, recall@5 ≥ 0.80) are Phase 2 gates on the synthetic bench, not claims about the live corpus: the live baseline (precision@5 0.44, noise 0.24-0.34) sits far below the floors, which is the headroom Phase 2 works against. The constants stay as written; per the plan, the precision column is expected to miss 0.90 on non-threshold arms (fixture cap).
- Knobs Phase 2 can turn, tied to modes above: wire the reranker into the MCP recall path (1), judge-model calibration (2), score threshold (3), fusion weights / identifier tokenization (4), embed-failure visibility (5), within-entity ranking (6), remember-side dedup (8), recency tiebreak / supersession hygiene (9).