# kosha Decision Layer — Design (Phase 1)

Date: 2026-12-13 · Branch: `feat/decision-model` · Status: approved in chat (approach 1), pending written-spec review

## Context

kosha stores curated company memory (fact/lesson/howto) with a hybrid recall path
(vector + FTS, RRF-fused) and a chat-LLM judge for insert/duplicate/supersede.
Two quality gaps:

1. **Ingestion quality** — the distiller (backfill) and the agent (live `kosha_remember`)
   decide what is durable and which category; nothing second-checks. Backfill runs over
   long sessions and can admit transient noise.
2. **Recall quality** — RRF fusion is a single-shot lexical+vector ranking; nothing
   judges whether a hit actually answers the query.

The decision model (`drex-max-v1`, `POST /v1/systemone` on cachyos:5040) does bounded
judgments — choice / noul / score with calibrated probabilities. This design adds a
**decision layer** at three touchpoints. The tool surface (`kosha_remember`,
`kosha_recall`, `kosha_profile`), the schema, and the embedding path do not change.

## Goals / Non-goals

**Goals**
- Validate + categorize candidate memories before they are stored.
- Upgrade the dedup judge from chat-LLM to decision-model judgments.
- Rerank recall results with a relevance rubric.
- Every touchpoint is optional: unset endpoint or any failure degrades to today's behavior.

**Non-goals**
- Tool surface changes, schema migrations, embedding changes, pi dependency.
- MCP server work (separate branch `phase-2/extension-api-mode`).
- Episodic experience, reflection/thoughts, task-conditioned retrieval — **Phase 2**, see below.

## Architecture

```
backfill: chunk ──► distiller (generation, unchanged)
                        │ candidates
                        ▼
              [A] validate — one decide() call per chunk
                  noul "durable?" + choice fact/lesson/howto per candidate
                        │ kept candidates (category = decision model's)
                        ▼
live: remember ──► [A] validate (single item, one call; skipped if chunk-pre-validated)
                        ▼
                  embed ──► candidates(top 8) ──► [B] judge — one decide() call
                        │                          choice insert/duplicate/supersede
                        │                          + noul "makes it obsolete?" per candidate
                        ▼
                    Postgres (unchanged)

recall: vector+FTS ──► RRF ──► [C] rerank — one decide() call, score rubric
                                   failure/timeout → RRF order unchanged
```

### One client: `src/decision.ts`

A thin, dependency-free wrapper (plain `fetch`, no pi):

```ts
decide(cfg, state, questions, fetchImpl?) => Promise<Record<string, DecisionAnswer>>
```

- `POST ${decisionEndpoint}/v1/systemone` with `{ state, questions }`,
  `AbortSignal.timeout(decisionTimeoutMs)`.
- Questions: `{ [id]: { type: "choice" | "noul" | "score", instructions, criteria } }`.
- Answers (wire contract verified against `system-one-core` validation):
  - choice → `{ choice: label, probabilities, confidence }`
  - noul → `{ noul: probability }`
  - score → `{ score, probabilities, legend }`
- Throws on transport/HTTP/protocol errors; every touchpoint catches and degrades.
- No `model` field — the endpoint serves the fixed decision model.

### Config (two new optional keys)

| Key | Env | Default |
|---|---|---|
| `decisionEndpoint` | `KOSHA_DECISION_ENDPOINT` | `http://100.73.184.79:5040` (empty string disables) |
| `decisionTimeoutMs` | `KOSHA_DECISION_TIMEOUT_MS` | `10000` |

Thresholds and pool sizes are named constants in code, not config: durability gate
`0.5`, obsolescence gate `0.5`, rerank pool `20`.

### Touchpoint A — validate (ingestion gate)

- **Backfill:** after `distill(chunk)`, one `decide()` call packs all candidates of the
  chunk (questions `durable_i` noul + `category_i` choice). Drop candidates with
  `noul < 0.5`; store the decision model's category. Then `remember()` runs with
  validation skipped (`RememberDeps.validated = true`).
- **Live `remember()`:** validates the single item in one call (before embed, so a
  rejected memory costs no embedding) unless `deps.validated`. Non-durable → `{ action: "rejected" }` (new `RememberResult`
  variant; `kosha_remember` reports it as "not durable, nothing stored").
- **Category rule:** the decision model's choice wins; the caller's category is only
  the fallback when the decision layer is unavailable.
- **Failure:** decide throws → keep the candidate with the caller's category (fail-open:
  a possible junk memory beats a lost one, consistent with the judge's fail-open).

### Touchpoint B — decision judge (replaces chat judge when configured)

`createDecisionJudge(cfg, fetch)` implements the existing `Judge` interface;
`remember.ts` is untouched (judge is injected). Wiring (backfill `main()`, extension)
picks `createDecisionJudge` when `decisionEndpoint` is set, else `createJudge`.

One `decide()` call per remember, state = new memory + candidate list, questions:
- `action`: choice `{ insert, duplicate, supersede }`
- `dup`: choice over candidate ids + `none` (which candidate is the duplicate)
- `obsolete_<id>`: noul per candidate ("does the new memory make this obsolete?")

Verdict mapping keeps `parseVerdict`'s safety: supersede ids = candidates with
`noul >= 0.5` (none → insert); duplicate id = `dup` answer if a candidate id, else
first candidate; unknown/invented ids can never retire a memory. Judge failure →
fail-open insert with `dedup: "skipped"` (unchanged).

### Touchpoint C — rerank (recall)

In `recall()`, after RRF and before `slice(0, limit)`: when the decision layer is
configured and the fused list has > 1 entry, take the top 20 (RRF order), one
`decide()` call with state = query and one `score` question per hit
(rubric: not relevant / partially relevant / directly relevant), sort by score
descending with ties in RRF order, return top `limit`. Any failure → RRF order
unchanged (today's behavior).

## Error handling

- Kosha invariant: recall/remember never fail a task on memory-infrastructure errors.
  All three touchpoints wrap `decide()` and degrade: A → keep candidate; B → insert;
  C → RRF order. Timeout is one of the failure modes (`decisionTimeoutMs`).
- drex serves one slot (`-np 1`); concurrent touches queue. Acceptable: each call is
  small, and timeouts degrade rather than block.

## Testing (vitest, no DB/endpoint — stub `fetchImpl`)

- `decision.ts`: request shape, answer normalization per type, throw on bad JSON /
  non-OK / timeout.
- validate: filters below threshold, category override, fail-open on throw,
  chunk-batching = one call.
- decision judge: verdict mapping incl. supersede-from-noul, duplicate fallback,
  invented ids discarded.
- rerank: order by score, tie → RRF, failure → unchanged.
- config: env overrides, default endpoint, empty-string disable.

## Phase 2 — deferred (do after Phase 1 ships)

Recorded 2026-12-13 after landscape research (wiki:
`sources/obs-2026-12-13-agent-memory-landscape-2026-vs-kosha-experience-reflection-t`):
episodic task-level experience, reflection/"thoughts" consolidation
(Generative-Agents-style memory stream + reflection tree, Letta sleep-time rethink),
and task-conditioned retrieval (recency × importance × relevance). Phase 1 constraints
for it: schema stays free to grow (Phase 1 adds no tables), `src/decision.ts` is the
shared primitive (importance scoring, workflow-worthiness noul, reranker all reuse it).
