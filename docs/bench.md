# Kosha retrieval bench — method + reproducibility

Published claim: **retrieval quality proven by ablation + scale** (roadmap
Phase 10 / F2, ZOS-391). Every number in README "Benchmarks" is transcribed
from a run of the commands below, never hand-typed from memory.

## What runs where

- **Ablation** (`npm run bench`): the synthetic fixture corpus
  (`tests/fixtures/bench-corpus.json`, fictional company Harborline), 4 arms
  (full / no-judge / fts-only / vector-only). Runs in CI on the self-hosted
  devserver runner (push-to-main + workflow_dispatch only).
- **Scale** (`npm run bench:scale`): 1,000,000 synthetic memories with link
  edges, generated deterministically by `scripts/scale-gen.ts` (seed 42).
  Manual run on devserver under tmux. It takes hours. Never run it on omarchy
  or GH-hosted runners (tailnet endpoints unreachable, capacity limits).
  Both runs write into a bench-owned database only (`KOSHA_BENCH_DSN`). The
  runner refuses any database whose name lacks "bench".

## Pinned model set (ids are never assumed, probe first)

```bash
curl -s http://100.73.184.79:8001/v1/models   # served embedding ids
```

As of the runs below: embeddings `embeddinggemma-2` (dim `768`), decision
endpoint `http://100.73.184.79:5040/v1` (base includes `/v1`, `decide()`
posts `<base>/systemone`), judge model `null` (`KOSHA_JUDGE_MODEL` unset in
both runs).

## Env

| Var | Needed | Meaning |
|---|---|---|
| `KOSHA_BENCH_DSN` | yes | bench-owned database (name must include "bench") |
| `KOSHA_ENDPOINT` | yes | embeddings endpoint (llama-swap) |
| `KOSHA_EMBEDDING_MODEL` / `KOSHA_EMBEDDING_DIM` | yes | pinned embedding id + dim |
| `KOSHA_DECISION_ENDPOINT` | yes | judge/decision base, includes `/v1` |
| `KOSHA_LLM_MODEL` / `KOSHA_JUDGE_MODEL` | no | recorded in results when present |
| `KOSHA_SCALE_MEMORIES` | no | scale run size (default 1000000) |
| `KOSHA_SCALE_QUERIES` | no | labeled queries (default 64) |
| `KOSHA_SCALE_SEED` | no | generator seed (default 42) |
| `KOSHA_SCALE_EMBED_CONCURRENCY` | no | embed pool width (default 8) |

## Commands

```bash
npm run bench                                    # ablation (fixture corpus)
KOSHA_SCALE_MEMORIES=1000000 npm run bench:scale # scale (devserver, tmux)
```

## Metrics

recall@5, precision@5, noise rate, held-out separation, p50/p95 per-query
latency, judge throughput (decisions/s during the query phase), seed
throughput (memories/s). Targets gate the fixture ablation only: recall@5
≥ 0.8, precision@5 ≥ 0.25, noise ≤ 0.25, and held-out separation (mean
pre-minScore rerank score of relevant-labeled hits strictly above noise-labeled
hits, pooled per query across the held-out slice `HELD_OUT_FROM` in
`scripts/bench-metrics.ts`). The reranker rubric scores knowledge containment
(does the memory contain what the query asks for), not lexical overlap. The
scale run reports honest numbers without a gate.

Ablation numbers in the README Benchmarks section are **(self-reported)** — transcribed from the pinned
devserver run on 2026-12-22 (full arm recall@5 0.889, precision@5 0.343,
noise 0.010); reproduce them with the commands in this file. Raw output of the two pinned runs is archived in `docs/launch/kosha-bench-run1.log` and `docs/launch/kosha-bench-run2.log`.
