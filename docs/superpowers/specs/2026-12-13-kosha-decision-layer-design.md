# Kosha Decision Layer — Design Spec (Phase 1)

Date: 2026-12-13 · Branch: `feat/decision-model` (worktree `~/code/pi-packages/kosha-decision-model`)
Status: **rev 2 — revised per review; awaiting user review**

## Problem

Kosha's ingestion is chat-LLM-driven end to end: the backfill distiller proposes
candidate memories, and the chat-LLM judge decides insert/duplicate/supersede.
Quality control and dedup depend on one generative model doing classification
work, with no durability gate at all (distiller output goes straight to the
judge) and no quality layer on recall (RRF order is final).

The decision model (`drex-max-v1` on `cachyos:5040`, `POST /v1/systemone`) is a
fast (~60–180 ms measured), cheap calibrated judge for exactly this: bounded
questions with known labels. Phase 1 inserts it at three touchpoints without
changing the tool surface, schema, or embeddings.

## Touchpoints

```
backfill chunk ──► [A] validate (batch noul durability + category choice)
                       │ kept candidates
live remember()  ──► [A'] validate (single item)
                       │
                    remember: entity → embed ──► [B] judge
                       │                           action choice + per-candidate
                       ▼                           obsolescence noul
                    Postgres

recall: vector+FTS ──► RRF fuse ──► [C] rerank (score rubric, top-20 pool) ──► top-k
```

### A. Validate (ingestion gate)

New `Validator` type, batch-shaped: `(items) => per-item {keep, category}`.

- **Backfill:** validates each whole chunk (max **10 candidates** per call —
  larger chunks split; cap keeps the call small: ≤ 20 questions per batch of 10)
  in **one** `decide()` call — two questions per candidate
  (`durable_i` noul, `category_i` choice). Rejected candidates are logged and
  counted in `BackfillSummary.rejected`; backfill calls `remember()` per kept
  candidate **without** a `validate` dep (the chunk was already validated).
  Backfill is a re-runnable batch job: if the validate call **throws**, the
  chunk counts as `failed` and is logged (not silently admitted). Dry-run
  validates too and logs rejected lines — that is its purpose.
- **`remember()` (live path):** calls `deps.validate?.([item])` with the single
  item; keeps the existing "no deps → behave as today" pattern, so
  `remember.test.ts` is unaffected. Validate runs **before `resolveEntity`**
  (today `resolveEntity` upserts the entity row first — a rejected memory must
  not create one) and before embed.
- Durability noul reuses the `DISTILL_SYSTEM` criteria wording (probe evidence:
  vague wording gave 0.64 on a durable fact; explicit criteria gave 0.99 vs
  0.002 on transient items — the 0.5 threshold only works with good wording).
  Keep if `noul >= 0.5` (constant).
- Category choice reuses `CATEGORY_DESCRIPTION`; overrides the caller's
  category **only when the choice confidence ≥ `CATEGORY_OVERRIDE_MIN_CONFIDENCE`
  (0.5 constant)** — a deliberate human/agent pick is not overridden by a
  low-confidence call. `remember()` must carry the category in a local
  variable used for both the INSERT and `JudgeInput` (it currently reads
  `input.category` twice).
- `RememberResult` gains a `rejected` variant; the extension reports
  "not durable, nothing stored (p=<probability>)" so the caller can tell why.
- Dashboard (human) submissions are gated the same way as agents — one rule,
  no per-source exceptions.

### B. Judge (dedup / supersession)

New `createDecisionJudge(cfg, fetch): Judge` implementing the existing `Judge`
interface from `src/llm.ts`. **`remember.ts` is untouched by B** (it is touched
by A for the validate step only).

`state` lists existing memories and the new item as `id → content`; each
`obsolete_<id>` question instruction names its candidate explicitly (the model
must not have to infer which UUID is which).

One `decide()` call with:

- `rel` choice question (criteria keys `none | dup | sup`, `dup`/`sup`
  only when existing memories exist).
- One `obsolete_<id>` noul question per existing memory.
- One `action` choice question (criteria keys `insert | duplicate | supersede`).

**Verdict precedence — `action` is authoritative. Every gate is
all-or-nothing: an unmet gate becomes insert, never a different verdict.**

- `action=duplicate` requires `rel=dup` (any other `rel` becomes **insert**),
  the `durable` noul ≥ 0.5 (`DUPLICATE_MIN_DURABILITY`) and the `action`
  choice's confidence ≥ 0.5 (`DUPLICATE_MIN_CONFIDENCE`). The verdict discards
  the new memory, so it needs a target: the candidate with the highest
  `obsolete_*` noul, ties keeping candidate order (similarity order).
  `obsolete` is **not** a gate for duplicate — a duplicate is by definition
  not obsolete, and the empty-obsolete → insert rule belongs to supersede.
- `action=supersede` requires `rel=sup` and the `obsolete_*` ids with
  noul ≥ 0.5 (`OBSOLETE_MIN`); an empty set becomes **insert**.
- `action=insert` → everything else is ignored.

The questions are packed into one raw `{action, id, ids}` object and passed
through the **existing `parseVerdict(raw, candidateIds)`** — id-safety and the
unknown-action guard are reused, not reimplemented.

**Deliberate exception to "degrade to today's behavior":** the old behavior is
the *chat* judge; when the decision judge's call fails it degrades to a blind
insert (fail-open), **not** to the chat judge — falling back would reintroduce
the latency and cost phase 1 removes. This is intentional.

### C. Rerank (recall quality)

New `Reranker` type: `(task, hits) => ordered hits`. `RecallDeps` gains
optional `rerank?: Reranker` (it has no `cfg` today, so the "when configured"
check must be injection, not config read).

- Pool: rerank the RRF top-**20**; hits beyond the pool are appended after the
  reranked ones in RRF order (so `limit > 20` still returns `limit` hits).
  Per-hit text is capped (~500 chars) in `state`.
- One `decide()` call, score rubric over hits (`hit_i`), ties broken by
  original RRF order. Rerank **reorders only — it never filters** low scorers.
- Hit content goes in `state` (`hit_i → content`); the question instruction
  names the task and the relevance criteria.
- Rerank failure (timeout, validation error) returns hits in original RRF
  order — today's behavior.
- `recall()` needs a small restructure: currently `slice(0, limit)` runs before
  the id→hit mapping. New order: fuse → map to hits → rerank → slice.

## decide() client (`src/decision.ts`)

Plain `fetch`, zero new dependencies (works from MCP server, backfill, web):

```ts
type Q =
  | { id: string; type: "noul"; instructions: string }
  | { id: string; type: "choice"; instructions: string; criteria: Record<string, null> }
  | { id: string; type: "score"; instructions: string; criteria: string[] };

async function decide(endpoint: string, timeoutMs: number, state: string,
  questions: Q[]): Promise<Record<string, unknown>>
```

Wire contract (verified against `system-one-core` `validation.js`/`http.js` and
a live probe of `drex-max-v1`):

- Request: `{state, questions}` where `questions` is an **id-keyed map** —
  `{"q1": {"type": "noul", "instructions": "…"}}` — not an array (the live
  server rejects arrays with 400; verified 2026-12-13). No `model` — default.
  Response envelope: `{model, answers: {[id]: {type, …}}, usage, latency_ms}`.
- Answers keyed by question id; each carries a `type` discriminator that must
  match the question type: noul → `{noul}` in [0,1]; choice → `{choice,
  probabilities, confidence}`; score → `{score, probabilities, confidence,
  legend}`. Score is **fractional** (e.g. 1.88 on a 0–2 rubric); `legend` is
  keyed by slot index, not level name.
- Choice `criteria` is an object keyed by label with `null` values; score
  `criteria` is an ordered array (≥ 2 levels). Noul has no `criteria`.
- `decide()` is **all-or-nothing** and throws on: missing answer for a question
  id; `type` mismatch; noul outside [0,1]; choice not among criteria keys;
  score NaN or outside [0, n−1]. A NaN score would make score sorts return
  undefined order silently — hence strictness.
- Per-call timeout via `AbortSignal.timeout(decisionTimeoutMs)`.

### Endpoint + timeout config

- `decisionEndpoint?: string` — **opt-in, no default.** Unset (or `""` in env
  or settings) means the whole layer is disabled and everything behaves as
  today. Measured latencies (~60–180 ms) make per-call overhead acceptable,
  but a default private Tailscale IP would cost every off-tailnet deployment a
  full timeout per call and silently swap the judge on upgrade.
- `decisionTimeoutMs?: number` — default **3000** (not 10 s: this sits on the
  agent's critical path); validated as a positive number, else default.
- Trailing slash normalized the way `llm.ts` already does — `…:5040` and
  `…:5040/v1` both resolve to `POST <base>/systemone` (a user who appends `/v1`
  must not get `/v1/v1/systemone` 404s).
- Env `KOSHA_DECISION_ENDPOINT` / `KOSHA_DECISION_TIMEOUT_MS` override settings.
  Both keys are **optional** in the `KoshaConfig` type, so existing test config
  literals keep passing `typecheck`. New config tests must set
  `KOSHA_GLOBAL_SETTINGS` (several existing tests read the real
  `~/.pi/agent/settings.json`).
- **Circuit breaker:** after a `decide()` failure, skip calls for 60 s
  (in-process module state) so a dead endpoint costs one timeout per minute,
  not per call.
- Both new keys documented in `docs/setup.md` and `CONTEXT.md`.

### Wiring

One helper: `createDecisionDeps(cfg, fetch?)` returns
`{judge, validate, rerank}` (each null when the endpoint is unset). Call sites:
backfill `main()`, `extensions/kosha.ts` (forward through `KoshaDeps`, which
gains the optional fields), and `web/src/lib/kosha.ts` (web gets the same
behavior as the extension — one rule everywhere). `RecallDeps`/`RememberDeps`
callers (`extensions/kosha.ts`, `web/src/app/api/recall/route.ts`) pick fields
explicitly, so wiring must reach both.

### Provenance

`remember()` records `provenance.validation: "run" | "skipped"` (optional key
in `Provenance`, jsonb — no schema change), mirroring existing `dedup`, so a
silently-disabled layer is detectable.

## Ripple list (the plan must reach all of these)

- `extensions/kosha.ts:113-122`: `rejected` currently falls through to
  "Stored memory ${result.id}." → prints "undefined". Add the branch.
- `web/src/components/memory-form.tsx:55-58`: any 200 shows "Memory saved" —
  wrong for `rejected`; `/api/remember` returns the result as-is.
- `scripts/backfill.ts:74-76`: `else` branch counts everything non-insert/
  supersede as `duplicates`; add `rejected`.
- `BackfillSummary` gains `rejected`; `tests/backfill.test.ts:58,97,125` use
  exact `toEqual` — all three break until updated.
- `RecallDeps`/`RememberDeps`/`KoshaDeps` type additions; both recall and
  remember call sites forward them.
- `tests/fakes.ts`: `fakeFetch` returns one fixed body — add a helper that
  echoes the request's question ids (judge/validate/rerank tests) and a `fetch`
  stub honoring `signal` (timeout test).

## Error handling

Every touchpoint degrades safely on any failure (timeout, HTTP error, wire
validation error, circuit-breaker open): A → memory not validated but kept
(skipped recorded in provenance); B → blind insert (deliberate exception,
see B); C → RRF order. The breaker prevents a dead endpoint from costing
timeouts on the agent path. **Invariant preserved: memory infra never fails a
task.**

## Testing

TDD per AGENTS.md. `fakeFetch`-style dependency injection (no network):

- `decision.test.ts`: request shape; each answer type parsed; each all-or-nothing
  throw condition; timeout aborts; trailing-slash normalization.
- `validate` tests: gate at 0.49/0.5; category override honored below the
  confidence threshold; rejected result shape; validate-before-`resolveEntity`
  (no entity row on reject).
- decision-judge tests: each precedence rule incl. `dup=none` → insert and
  empty-obsolete → insert; low-confidence duplicate ignored; failure → blind
  insert; existing `parseVerdict` id-safety cases still pass through it.
- rerank tests: reorder, ties by RRF order, pool overflow appended, never
  filters, failure keeps order.
- backfill tests: rejected counter (and the three exact-`toEqual` updates);
  validate-throw → chunk failed; batch cap split at 10.
- config tests: optional keys absent → disabled; env `""` disables; timeout
  normalization; `KOSHA_GLOBAL_SETTINGS` isolation.

## Out of scope (Phase 2, recorded per user decision 2026-12-13)

- Episodic "experience" memory type; thought/reflection consolidation
  (SCM/ReMe pattern: transient thoughts distilled on a cycle into curated
  lessons); task-conditioned recall.
- Constraints phase 1 must honor: category set stays additive (`fact|lesson|
  howto` + phase-2 additions); provenance jsonb is the extension point for
  thought-lineage; the validate/judge/rerank seams (Validator, Reranker,
  Judge) are where task-conditioning hooks in later.

## Risks

- `drex-max-v1` context window vs. a 60k-char chunk — the 10-candidate batch
  cap keeps calls small, but the plan should probe one real-size chunk before
  shipping.
- Threshold calibration (0.5 durability, 0.5 category confidence, 0.5
  duplicate) rests on four durability probes; expect tuning after first real
  backfill runs.