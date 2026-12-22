# ZOS-397 Plan Review

**Plan:** `docs/superpowers/plans/2026-12-22-zos-397-async-capture.md`
**Spec:** `docs/superpowers/specs/2026-12-22-zos-397-async-capture-design.md`
**Repo checked:** `/home/arjun/code/pi-packages/kosha-zos-397` @ `26d8086` (branch `zos-397-async-capture`)

## Plan Review

**Status:** Issues Found

Method: applied Tasks 1–5 verbatim to a disposable copy of the repo (`~/​.cache/plan-check`, node_modules hard-linked), ran `npm run typecheck`, `npm test`, `npm test -w web`, `npm run build -w web`, `bash -n scripts/capture-metrics.sh`. Findings below are from those runs, not inspection alone.

### Verified green (no change needed)

- Task 1 DDL appends cleanly to `src/schema.sql` (file ends with newline, single multi-statement query via `applySchema`; `gen_random_uuid()` is already the file's style). Root `npm test` stays green with the table added (419 tests).
- Task 3 route rewrite + `web/src/app/api/capture/routes.test.ts`: 3/3 pass against the real `parseCapture` / `json` / `errorResponse` helpers; test mocking pattern matches `web/src/app/api/secrets/routes.test.ts`.
- Task 4 comment edits match the current lines in `connectors/sync.mjs:174` and `web/src/lib/curation.ts:17` exactly.
- Task 5 insertion points match `scripts/capture-metrics.sh` (drain block between the 16-turn `for` loop at lines 52–59 and `# p95 = ...` at line 61; cleanup function at lines 16–23). Patched script passes `bash -n`.
- Spec coverage §1–§6 + decisions maps correctly to Tasks 1–6; out-of-scope items untouched; prior spec-review findings (IF NOT EXISTS, unvalidated requeue, 240s cap, self-scheduling poller, worker.ts note, provenance stamps) are all addressed.

---

### Issue 1 (blocking) — Task 4: `web/src/instrumentation.ts` fails typecheck and Next build

**Location:** Task 4 Step 1, `web/src/instrumentation.ts` line 28 (`provenance: { ...row.provenance, by: row.entity, ... }`), caused by Task 2's `QueueRow.provenance: Record<string, unknown>`.

**What's wrong:** `remember()` expects `provenance: Omit<Provenance, "dedup">` (`src/remember.ts:30`), which requires typed `session_id: string | null` and `machine: string`. Spreading `Record<string, unknown>` yields `{ by: string; validation: "run"; cwd: string; model: null; [x: string]: unknown }`, which is not assignable. Actual output:

```
src/instrumentation.ts(28,17): error TS2739: Type '{ by: string; validation: "run"; cwd: string; model: null; }' is missing the following properties from type 'Omit<Provenance, "dedup">': session_id, machine
```

**Why it's a real problem:** Task 4 Step 3 says `npm run build -w web && npm test && npm run typecheck` expected PASS. Both `npm run typecheck` and `next build` (which typechecks) fail here, so Task 4 cannot commit as written and every later phase boundary is red.

**Suggested fix:** Type the queue row to the shape `parseCapture` actually returns (`web/src/lib/validate.ts:82–84`) in Task 2:

```ts
export interface QueueRow {
  id: string;
  entity: string;
  provenance: { session_id: string | null; machine: string };
  turns: CaptureTurn[];
  attempts: number;
}
```

(keep `enqueueCapture`'s `provenance: Record<string, unknown>` param). Verified: with this change `npm run typecheck` (web) and `npm run build -w web` (Next 16.5.1, Turbopack) pass, and the route test still passes.

---

### Issue 2 (blocking) — Task 2: 4 of 7 `tests/capture-queue.test.ts` tests fail against the plan's own implementation

**Location:** Task 2 Step 1 test file.

**What's wrong** (actual `vitest` run against the plan's `src/capture-queue.ts`):

1. `claims, runs capture, deletes on success` — the `queueDb` handler `(sql) => expect(sql).toContain("FOR UPDATE SKIP LOCKED")` runs for **every** query, including the claim UPDATE and the DELETE, and throws:
   `AssertionError: expected 'UPDATE capture_queue SET status = 'p…' to contain 'FOR UPDATE SKIP LOCKED'`.
   Even after guarding the handler, `db.calls.find((c) => c.sql.includes("status = 'processing'"))` matches the **SELECT** first (its stale clause contains `status = 'processing'`), so `claimed.params` is `[5]`, not `["q1"]`.
2. `requeues when the outcome is unvalidated` — `find(c => c.sql.includes("status = 'queued'"))` matches the SELECT (`WHERE status = 'queued'`), params `[5]` ≠ `["q1"]` → `expected [ 5 ] to deeply equal [ 'q1' ]`.
3. `leaves the row processing on throw` — `some(c => c.sql.includes("status = 'queued'"))` is `true` because of the SELECT → `expected true to be false`.
4. `never overlaps drains and stops cleanly` — `await startedP` is awaited **before** any fake-timer advance, so the first `setTimeout(1000)` never fires and the test hangs until the 20s timeout (`Error: Test timed out in 20000ms`).

**Why it's a real problem:** Task 2 Step 4 expects PASS and the TDD cycle cannot complete; an engineer following the plan sees a red suite and has to debug the plan's own tests, not the implementation. The implementation itself is correct — it passes once the assertions are fixed.

**Suggested fix:**

- Match the claim/requeue/fail statements unambiguously: `"SET status = 'processing'"`, `"SET status = 'queued'"`, `"SET status = 'failed'"`.
- Scope the handler assertion: `(sql) => { if (sql.includes("FROM capture_queue")) expect(sql).toContain("FOR UPDATE SKIP LOCKED"); }`.
- In the `startCaptureDrain` test, add `await vi.advanceTimersByTimeAsync(1000);` before `await startedP;`.

Verified: with those edits, 7/7 pass; full `npm test` (419 root + 139 web) green.

---

### Issue 3 (blocking-ish, harness-only) — Task 5: cleanup trap can leak synthetic memories from an in-flight worker

**Location:** Task 5 Step 1 (cleanup trap in `scripts/capture-metrics.sh`).

**What's wrong:** The added `DELETE FROM capture_queue …` runs after the supersede UPDATE, but deleting a row that is currently `processing` does not cancel the worker's in-flight `captureTurns`/`remember` call. On the new timeout path (`exit 1` after 240s, or any early exit while a row is `processing`), cleanup supersedes existing memories and deletes the queue row, then the worker finishes its LLM round-trip and inserts fresh memories with the run's `session_id` **after** cleanup — leaving active synthetic rows in recall. That is the exact leak the existing comment ("leaked synthetic rows would stay in production recall") is guarding against. Also: the new `psql … DELETE` has no failure check (unlike the supersede `if ! psql …; then echo CLEANUP FAILED; exit 1; fi`), and if it is placed inside the existing `if` block rather than after the `fi`, it is skipped when the supersede fails.

**Suggested fix:** In `cleanup()`, after the supersede `if … fi` block:

```bash
  if ! psql "$KOSHA_DSN" -q -c "DELETE FROM capture_queue WHERE provenance->>'session_id' = '$RUN' AND status = 'queued'" >/dev/null; then
    echo "CLEANUP FAILED: queued capture_queue rows for $RUN may remain" >&2
    exit 1
  fi
  # An in-flight worker (processing) still inserts memories after we return;
  # wait for it to settle, then supersede what it wrote.
  deadline=$(( $(date +%s) + 60 ))
  while [ "$(psql "$KOSHA_DSN" -tAc "SELECT count(*) FROM capture_queue WHERE provenance->>'session_id' = '$RUN' AND status = 'processing'")" -gt 0 ] \
        && [ "$(date +%s)" -lt "$deadline" ]; do sleep 2; done
  if ! psql "$KOSHA_DSN" -q -c "UPDATE memories SET status='superseded', updated_at=now() WHERE provenance->>'session_id' = '$RUN' AND status='active'" >/dev/null; then
    echo "CLEANUP FAILED: rows for $RUN may still be active — supersede them manually" >&2
    exit 1
  fi
  psql "$KOSHA_DSN" -q -c "DELETE FROM capture_queue WHERE provenance->>'session_id' = '$RUN'" >/dev/null
```

(Minimal alternative if you don't want a wait loop: do the existing supersede once, delete queue rows, then repeat the supersede after a bounded sleep — the point is that supersede must happen after any in-flight worker has finished.) Note the stale-claim window is 5 min > the 240s drain cap, so a crashed worker's row can never recover inside the harness run — that path fails loudly at the 240s timeout, which is acceptable.

---

### Issue 4 (non-blocking) — Task 4: `register()` calls `runtimeDeps()` unguarded at server boot

**Location:** Task 4 Step 1, first line of `register()`.

**What's wrong:** `runtimeDeps()` → `base()` → `loadConfig()` (`src/config.ts`), which throws when `dsn`/`embeddingDim` are missing or recall settings are malformed. Next rethrows `register()` errors out of `prepare()` (verified in `next/dist/server/lib/router-utils/instrumentation-globals.external.js` `registerInstrumentation` and `next/dist/server/lib/render-server.js:124`), so `next start`/`next dev` will fail to boot without a complete kosha config. Today config is only read per-request, so the app (e.g. `/setup`, static pages, a fresh checkout) still boots without it. Separately, capturing `deps` once at register means dashboard settings changes (judge/decision endpoint) no longer take effect on capture until restart, unlike the old per-request `runtimeDeps()`.

**Suggested fix:** Wrap the `register()` body in `try { … } catch (error) { console.error("[capture-queue] drainer not started:", error); }` (or resolve `runtimeDeps()` lazily inside the tick). Add a one-line comment if capturing deps at boot is intended.

---

### Issue 5 (non-blocking) — Task 2: `FOR UPDATE SKIP LOCKED` in autocommit is a no-op lock

**Location:** Task 2 `drainOnce` SELECT + claim UPDATE.

**What's wrong:** `db.query` runs each statement in its own autocommit transaction, so the row lock taken by the SELECT is released at statement end; the claim UPDATE is a second statement. Safe with exactly one web process (the self-scheduling poller guarantees one drain at a time), but two web instances against the same DB can claim the same row (double capture; the dedup judge mitigates but does not prevent it).

**Suggested fix:** No change needed for the single-process deployment the spec describes. If multi-instance is ever possible, collapse claim into one statement (`UPDATE capture_queue SET status='processing', claimed_at=now(), attempts=attempts+1 WHERE id = (SELECT id FROM capture_queue WHERE … FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`) or wrap SELECT+UPDATE in `db.transaction`. A one-line `shortcut:` comment in `drainOnce` would record the limit.

---

### Phase-boundary summary after fixes

| Task | Boundary state |
|---|---|
| 1 | Green (root tests 419 pass, typecheck clean) |
| 2 | Green only after Issue 2 test fixes; implementation passes as written |
| 3 | Green as written (route tests 3/3, root+web suites pass) |
| 4 | Green only after Issue 1 provenance type fix; `next build` passes with it |
| 5 | Syntax valid; Issue 3 affects the harness timeout/leak path only |
| 6 | Release steps only; `<FILL FROM RUN>` is intentionally filled in Step 3 |
