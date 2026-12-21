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

recall@5, precision@5 (informational, the fixture caps it, see the TARGETS
comment in `scripts/bench.ts`), noise rate, p50/p95 per-query latency, judge
throughput (decisions/s during the query phase), seed throughput
(memories/s). Targets gate the fixture ablation only. The scale run reports
honest numbers without a gate.
