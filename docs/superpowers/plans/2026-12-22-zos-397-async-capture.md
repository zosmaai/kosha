# ZOS-397 Async Capture Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `POST /api/capture` return 202 after a durable enqueue so the detached engine child completes in <2s, with a background worker running the existing distill→validate→remember pipeline.

**Architecture:** One additive Postgres queue table; the route becomes an INSERT; a self-scheduling poller in Next's `instrumentation.ts` drains rows one at a time (single-slot decision endpoint forbids concurrency) through the unchanged `captureTurns`. Failures retry via the queue; after 5 attempts a row is marked `failed` and stays visible.

**Tech Stack:** TypeScript, Next.js 16 (App Router, instrumentation hook), Postgres (pg), vitest + FakeDb.

**Roadmap:** `docs/superpowers/specs/2026-12-18-kosha-growth-roadmap-design.md` (§C1 budget) — this ticket is its Phase 5 follow-up decision, not a roadmap phase.

**Phase:** Single-plan implementation.

**Spec:** `docs/superpowers/specs/2026-12-22-zos-397-async-capture-design.md` (approved 2026-12-22).

**Conventions:** work in `/home/arjun/code/pi-packages/kosha-zos-397` (branch `zos-397-async-capture`); `npm test` (136 vitest, grows) + `npm run typecheck` green at every commit; merge-commit PR with `(ZOS-397)` trailer; never push main.

---

### Task 1: Queue table DDL

**Files:**
- Modify: `src/schema.sql` (append after the last table)

- [ ] **Step 1: Add the table**

Append to `src/schema.sql` (match the file's `IF NOT EXISTS` style — `applySchema` reruns the whole file on every migrate/boot):

```sql
-- Live capture queue (ZOS-397): raw turns awaiting async distill/validate/remember.
-- Transient machinery, not memory: completed rows are deleted; failed rows stay for inspection.
CREATE TABLE IF NOT EXISTS capture_queue (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity      text NOT NULL,
  provenance  jsonb NOT NULL,
  turns       jsonb NOT NULL,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'failed')),
  attempts    integer NOT NULL DEFAULT 0,
  claimed_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS capture_queue_pending ON capture_queue (created_at) WHERE status <> 'failed';
```

- [ ] **Step 2: Run tests**

Run: `npm test && npm run typecheck`
Expected: PASS (migrate tests assert memory tables/indexes only — unaffected).

- [ ] **Step 3: Commit**

```bash
git add src/schema.sql
git commit -m "feat: capture_queue table for async capture (ZOS-397)"
```

---

### Task 2: Queue module (`src/capture-queue.ts`) — TDD

**Files:**
- Create: `src/capture-queue.ts`
- Test: `tests/capture-queue.test.ts`

Pattern reference: `tests/fakes.ts` (`FakeDb` records every query; handler answers by SQL), `tests/capture.test.ts` (outcome shapes).

- [ ] **Step 1: Write the failing tests**

Create `tests/capture-queue.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fakes";
import { drainOnce, enqueueCapture, startCaptureDrain, MAX_ATTEMPTS } from "../src/capture-queue";

const row = { id: "q1", entity: "arjun", provenance: { machine: "capture", session_id: null }, turns: [{ role: "user" as const, text: "x" }], attempts: 0 };
const ok = { stored: [], rejected: 0, unvalidated: 0 };

/** FakeDb answering SELECT-from-queue with `rows`; everything else returns []. */
function queueDb(rows: Record<string, unknown>[]) {
  return new FakeDb((sql) => {
    if (sql.includes("FROM capture_queue") && sql.trimStart().startsWith("SELECT")) {
      expect(sql).toContain("FOR UPDATE SKIP LOCKED");
      return rows;
    }
    return [];
  });
}

describe("enqueueCapture", () => {
  it("inserts one row and returns its id", async () => {
    const db = new FakeDb(() => [{ id: "q1" }]);
    expect(await enqueueCapture(db, "arjun", { session_id: null, machine: "capture" }, row.turns)).toBe("q1");
    const ins = db.calls.find((c) => c.sql.includes("INSERT INTO capture_queue"))!;
    expect(ins.params).toEqual(["arjun", JSON.stringify({ session_id: null, machine: "capture" }), JSON.stringify(row.turns)]);
  });
});

describe("drainOnce", () => {
  it("does nothing on an empty queue", async () => {
    const capture = vi.fn();
    const db = queueDb([]);
    expect(await drainOnce({ db, capture })).toBe(false);
    expect(capture).not.toHaveBeenCalled();
  });

  it("claims, runs capture, deletes on success", async () => {
    const capture = vi.fn(async () => ok);
    const db = queueDb([row]);
    expect(await drainOnce({ db, capture })).toBe(true);
    expect(capture).toHaveBeenCalledWith(row);
    const claimed = db.calls.find((c) => c.sql.includes("SET status = 'processing'"))!;
    expect(claimed.params).toEqual(["q1"]);
    expect(db.calls.some((c) => c.sql.includes("DELETE FROM capture_queue"))).toBe(true);
  });

  it("requeues when the outcome is unvalidated (outage never drops)", async () => {
    const db = queueDb([row]);
    await drainOnce({ db, capture: async () => ({ stored: [], rejected: 0, unvalidated: 2 }) });
    const re = db.calls.find((c) => c.sql.includes("SET status = 'queued'"))!;
    expect(re.params).toEqual(["q1"]);
    expect(db.calls.some((c) => c.sql.includes("DELETE"))).toBe(false);
  });

  it("leaves the row processing on throw (stale window retries)", async () => {
    const db = queueDb([row]);
    await drainOnce({ db, capture: async () => { throw new Error("llm down"); }, log: () => {} });
    expect(db.calls.some((c) => c.sql.includes("DELETE"))).toBe(false);
    expect(db.calls.some((c) => c.sql.includes("SET status = 'queued'"))).toBe(false);
  });

  it("marks failed and skips capture at MAX_ATTEMPTS", async () => {
    const capture = vi.fn();
    const db = queueDb([{ ...row, attempts: MAX_ATTEMPTS }]);
    expect(await drainOnce({ db, capture, log: () => {} })).toBe(true);
    expect(capture).not.toHaveBeenCalled();
    expect(db.calls.some((c) => c.sql.includes("status = 'failed'"))).toBe(true);
  });
});

describe("startCaptureDrain", () => {
  it("never overlaps drains and stops cleanly", async () => {
    vi.useFakeTimers();
    let started!: () => void;
    let proceed!: () => void;
    const gateOpen = new Promise<void>((r) => { proceed = r; });
    const startedP = new Promise<void>((r) => { started = r; });
    const slow = vi.fn(async () => { started(); await gateOpen; return ok; });
    const db = queueDb([row]);
    const stop = startCaptureDrain({ db, capture: slow }, 1000);
    await vi.advanceTimersByTimeAsync(1000); // arm the first tick
    await startedP; // first drain is mid-flight
    await vi.advanceTimersByTimeAsync(10_000); // unguarded ticks would pile up here
    expect(slow).toHaveBeenCalledTimes(1);
    proceed();
    await vi.advanceTimersByTimeAsync(1000);
    expect(slow).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(slow).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/capture-queue.test.ts`
Expected: FAIL — cannot import `../src/capture-queue`.

- [ ] **Step 3: Implement `src/capture-queue.ts`**

```ts
import type { CaptureTurn } from "./capture";
import type { Db } from "./db";

export interface QueueRow {
  id: string;
  entity: string;
  /** Exactly what parseCapture returns — remember()'s provenance needs the typed fields. */
  provenance: { session_id: string | null; machine: string };
  turns: CaptureTurn[];
  attempts: number;
}

/** What the worker needs back from capture: enough to decide delete vs requeue. */
export interface CaptureOutcomeLite {
  stored: unknown[];
  rejected: number;
  unvalidated: number;
}

export const MAX_ATTEMPTS = 5;
export const STALE_MINUTES = 5;

export async function enqueueCapture(
  db: Db,
  entity: string,
  provenance: { session_id: string | null; machine: string },
  turns: CaptureTurn[],
): Promise<string> {
  const rows = await db.query<{ id: string }>(
    "INSERT INTO capture_queue (entity, provenance, turns) VALUES ($1, $2::jsonb, $3::jsonb) RETURNING id",
    [entity, JSON.stringify(provenance), JSON.stringify(turns)],
  );
  return rows[0]!.id;
}

export interface DrainDeps {
  db: Db;
  /** Runs the full pipeline for one row (captureTurns + linkStored + remember stamps). */
  capture: (row: QueueRow) => Promise<CaptureOutcomeLite>;
  log?: (line: string) => void;
}

/** Drain one row. Returns false when the queue is empty. */
export async function drainOnce(deps: DrainDeps): Promise<boolean> {
  // shortcut: FOR UPDATE SKIP LOCKED runs in autocommit — the lock releases
  // before the claim UPDATE below. Safe for one web process; upgrade to a
  // single UPDATE...RETURNING claim if a second drainer ever appears.
  const rows = await deps.db.query<QueueRow>(
    `SELECT id, entity, provenance, turns, attempts
       FROM capture_queue
      WHERE status = 'queued'
         OR (status = 'processing' AND claimed_at < now() - ($1) * interval '1 minute')
      ORDER BY created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1`,
    [STALE_MINUTES],
  );
  const row = rows[0];
  if (!row) return false;
  if (row.attempts >= MAX_ATTEMPTS) {
    await deps.db.query("UPDATE capture_queue SET status = 'failed' WHERE id = $1", [row.id]);
    deps.log?.(`[capture-queue] giving up on ${row.id} after ${row.attempts} attempts — left as failed`);
    return true;
  }
  await deps.db.query(
    "UPDATE capture_queue SET status = 'processing', claimed_at = now(), attempts = attempts + 1 WHERE id = $1",
    [row.id],
  );
  try {
    const outcome = await deps.capture(row);
    if (outcome.unvalidated > 0) {
      // Validator/embed outage: retry instead of silently dropping candidates
      // (curation invariant: unvalidated → source kept for retry).
      await deps.db.query("UPDATE capture_queue SET status = 'queued' WHERE id = $1", [row.id]);
    } else {
      await deps.db.query("DELETE FROM capture_queue WHERE id = $1", [row.id]);
    }
  } catch (error) {
    // Row stays 'processing'; the stale window (§ spec 3) returns it to the pool.
    deps.log?.(`[capture-queue] ${row.id} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return true;
}

/** Self-scheduling poller: the next tick is armed only after the drain settles,
 *  so ticks can never overlap (single-slot decision endpoint). Returns stop(). */
export function startCaptureDrain(deps: DrainDeps, intervalMs = 1000): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const tick = async (): Promise<void> => {
    if (stopped) return;
    try {
      await drainOnce(deps);
    } catch (error) {
      deps.log?.(`[capture-queue] drain error: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!stopped) timer = setTimeout(() => void tick(), intervalMs);
  };
  timer = setTimeout(() => void tick(), intervalMs);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/capture-queue.test.ts && npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/capture-queue.ts tests/capture-queue.test.ts
git commit -m "feat: capture queue module — enqueue, drain, self-scheduling poller (ZOS-397)"
```

---

### Task 3: Route becomes an enqueue (202)

**Files:**
- Modify: `web/src/app/api/capture/route.ts` (full rewrite)
- Test: `web/src/app/api/capture/routes.test.ts` (create)

Pattern reference: `web/src/app/api/secrets/routes.test.ts` (vi.mock of `next/headers`, auth, `@/lib/kosha`).

- [ ] **Step 1: Write the failing route test**

Create `web/src/app/api/capture/routes.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/agent-auth", () => ({ requireAgent: vi.fn() }));
vi.mock("@/lib/kosha", () => ({ runtimeDeps: vi.fn(() => ({ db: {} })) }));
vi.mock("@kosha/capture-queue", () => ({ enqueueCapture: vi.fn(async () => "q1") }));

const { requireAgent } = await import("@/lib/agent-auth");
const { enqueueCapture } = await import("@kosha/capture-queue");

const post = (body: unknown) =>
  new Request("http://localhost/api/capture", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const valid = {
  turns: [{ role: "user", text: "books close on the 5th" }, { role: "assistant", text: "noted" }],
  provenance: { session_id: "s1", machine: "capture-metrics" },
};

describe("POST /api/capture (async)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rejects unauthenticated callers with 401", async () => {
    vi.mocked(requireAgent).mockResolvedValue(null);
    expect((await POST(post(valid))).status).toBe(401);
  });

  it("enqueues and returns 202 with the queue id", async () => {
    vi.mocked(requireAgent).mockResolvedValue({ entity: "arjun" } as never);
    const res = await POST(post(valid));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ queued: "q1" });
    expect(enqueueCapture).toHaveBeenCalledWith(
      {}, // runtimeDeps().db
      "arjun",
      valid.provenance,
      valid.turns,
    );
  });

  it("rejects bad turns with 400 and enqueues nothing", async () => {
    vi.mocked(requireAgent).mockResolvedValue({ entity: "arjun" } as never);
    const res = await POST(post({ turns: [] }));
    expect(res.status).toBe(400);
    expect(enqueueCapture).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -w web -- capture`
Expected: FAIL — route still returns 200 with `{stored,…}` / enqueue never called.

- [ ] **Step 3: Rewrite the route**

Replace `web/src/app/api/capture/route.ts` entirely:

```ts
import { headers } from "next/headers";
import { errorResponse, json } from "@/lib/http";
import { requireAgent } from "@/lib/agent-auth";
import { runtimeDeps } from "@/lib/kosha";
import { parseCapture } from "@/lib/validate";
import { enqueueCapture } from "@kosha/capture-queue";

/** ZOS-397: durable enqueue + 202. The LLM pipeline (distill → validate →
 *  remember) runs in the instrumentation drain; see src/capture-queue.ts. */
export async function POST(request: Request) {
  const caller = await requireAgent(await headers());
  if (!caller) return json({ error: "not signed in" }, 401);
  try {
    const { turns, provenance } = parseCapture((await request.json()) as Record<string, unknown>);
    const deps = await runtimeDeps();
    const id = await enqueueCapture(deps.db, caller.entity, provenance, turns);
    return json({ queued: id }, 202);
  } catch (error) {
    return errorResponse(error);
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test && npm run typecheck`
Expected: PASS (web suite picks up the new routes.test.ts).

- [ ] **Step 5: Commit**

```bash
git add web/src/app/api/capture/route.ts web/src/app/api/capture/routes.test.ts
git commit -m "feat: capture route enqueues and returns 202 (ZOS-397)"
```

---

### Task 4: Drain worker (instrumentation) + stale comments

**Files:**
- Create: `web/src/instrumentation.ts`
- Modify: `connectors/sync.mjs:174` (comment only)
- Modify: `web/src/lib/curation.ts:17` (comment only)

- [ ] **Step 1: Create `web/src/instrumentation.ts`**

```ts
import { captureTurns } from "@kosha/capture";
import { linkStored } from "@kosha/edges";
import { remember } from "@kosha/remember";
import { startCaptureDrain } from "@kosha/capture-queue";
import { runtimeDeps } from "@/lib/kosha";

/** ZOS-397: drain the capture queue in the web process. register() runs once
 *  per server process; the drainer is self-scheduling and never overlaps.
 *  Deps are captured at boot — dashboard judge-endpoint changes need a restart. */
export async function register(): Promise<void> {
  try {
    const deps = await runtimeDeps();
    startCaptureDrain({
      db: deps.db,
      capture: async (row) => {
        const outcome = await captureTurns(
          {
            distill: deps.distill,
            validate: deps.validate,
            remember: (category, content) =>
              remember(
                {
                  db: deps.db,
                  cfg: deps.cfg,
                  embed: deps.embed,
                  judge: deps.judge,
                  // Stamps the route used to apply: by must stay the caller,
                  // validation forced "run" (captureTurns never calls remember
                  // without a validator), cwd/model unset for captures.
                  provenance: { ...row.provenance, by: row.entity, validation: "run", cwd: "", model: null },
                },
                { category, content, entity: row.entity },
              ),
          },
          { turns: row.turns },
        );
        // Best-effort linkage (spec §B1): a lost edge never fails the capture.
        try {
          await linkStored(deps.db, null, outcome.stored.flatMap((r) => ("id" in r ? [r.id] : [])));
        } catch {
          // ignore — B2 can re-derive edges from memories + provenance
        }
        return outcome;
      },
      log: (line) => console.log(line),
    });
  } catch (error) {
    // A bad config must not prevent the server from booting (register() throwing
    // aborts prepare()); the route keeps enqueueing, the drain just never starts.
    console.error(`[capture-queue] drain not started: ${error instanceof Error ? error.message : String(error)}`);
  }
}
```

Why instrumentation and not `scripts/worker.ts`: the manual/devserver deployment runs only the web service, so the drainer must live where the route lives. `scripts/worker.ts` keeps its session-sync role (spec §3).

- [ ] **Step 2: Update the two stale comments**

`connectors/sync.mjs` line ~174, replace:

```js
          // route consumes (spec §1). 60s: distill + validate + embed + judge.
```

with:

```js
          // route consumes (spec §1). ZOS-397: the route returns 202 after a
          // durable enqueue; the 60s timeout is now a harmless upper bound.
```

`web/src/lib/curation.ts` line ~17, replace:

```ts
 * counts. captureTurns is synchronous, so there is no "pending" state to show.
```

with:

```ts
 * counts. Captured turns are queued async (ZOS-397, capture_queue), so there
 * is no synchronous "pending" state to show here.
```

- [ ] **Step 3: Build + tests**

Run: `npm run build -w web && npm test && npm run typecheck`
Expected: PASS (build compiles instrumentation.ts; Next runs `register()` outside build phase).

- [ ] **Step 4: Commit**

```bash
git add web/src/instrumentation.ts connectors/sync.mjs web/src/lib/curation.ts
git commit -m "feat: drain capture queue from instrumentation; stale comments (ZOS-397)"
```

---

### Task 5: Metrics harness — drain wait + queue cleanup

**Files:**
- Modify: `scripts/capture-metrics.sh`

Shell — no unit test; verified by the Task 6 bench run. Syntax-check after editing.

- [ ] **Step 1: Replace the cleanup trap**

Replace the whole `cleanup()` function in `scripts/capture-metrics.sh` with:

```bash
cleanup() {
  # Queue rows are transient — DELETE them (the no-hard-deletes invariant
  # governs memories). Deleting a 'processing' row does NOT stop the in-flight
  # worker, so wait for it to settle before superseding what it writes.
  if ! psql "$KOSHA_DSN" -q -c "DELETE FROM capture_queue WHERE provenance->>'session_id' = '$RUN' AND status = 'queued'" >/dev/null; then
    echo "CLEANUP FAILED: queued capture_queue rows for $RUN may remain" >&2
    exit 1
  fi
  deadline=$(( $(date +%s) + 60 ))
  while [ "$(psql "$KOSHA_DSN" -tAc "SELECT count(*) FROM capture_queue WHERE provenance->>'session_id' = '$RUN' AND status = 'processing'")" -gt 0 ] \
        && [ "$(date +%s)" -lt "$deadline" ]; do sleep 2; done
  # Supersession only — never DELETE memories. A failed supersede must be loud:
  # leaked synthetic rows would stay in production recall.
  if ! psql "$KOSHA_DSN" -q -c "UPDATE memories SET status='superseded', updated_at=now() WHERE provenance->>'session_id' = '$RUN' AND status='active'" >/dev/null; then
    echo "CLEANUP FAILED: rows for $RUN may still be active — supersede them manually" >&2
    exit 1
  fi
  if ! psql "$KOSHA_DSN" -q -c "DELETE FROM capture_queue WHERE provenance->>'session_id' = '$RUN'" >/dev/null; then
    echo "CLEANUP FAILED: capture_queue rows for $RUN may remain" >&2
    exit 1
  fi
}
```

- [ ] **Step 2: Add the drain wait**

Insert between the 16-turn `for` loop and the `# p95 = ...` line:

```bash
# ZOS-397: the worker is async — wait for this run's queue rows to drain
# before dumping candidates, or the dump races the worker. >=240s: 16
# sequential rows at the Phase 5 per-call range (~63-119s) plus tick latency.
deadline=$(( $(date +%s) + 240 ))
while true; do
  pending="$(psql "$KOSHA_DSN" -tAc "SELECT count(*) FROM capture_queue WHERE provenance->>'session_id' = '$RUN' AND status IN ('queued','processing')")"
  failed="$(psql "$KOSHA_DSN" -tAc "SELECT count(*) FROM capture_queue WHERE provenance->>'session_id' = '$RUN' AND status = 'failed'")"
  if [ "$failed" -gt 0 ]; then
    echo "GATE FAILED: $failed queue row(s) failed for $RUN — inspect capture_queue"; exit 1
  fi
  [ "$pending" -eq 0 ] && break
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "GATE FAILED: queue not drained within 240s ($pending pending)"; exit 1
  fi
  sleep 2
done
```

- [ ] **Step 3: Syntax check**

Run: `bash -n scripts/capture-metrics.sh`
Expected: no output (valid).

- [ ] **Step 4: Commit**

```bash
git add scripts/capture-metrics.sh
git commit -m "test: capture-metrics waits for queue drain + cleans queue rows (ZOS-397)"
```

---

### Task 6: Bench verification, PR, ticket

**Files:** none in repo (verification + release). Conventions: heavy LLM runs on **devserver** under tmux via tailnet endpoints; bench DBs isolated (`docs/bench.md`); DSN passwords never committed; model ids probed via `/v1/models`, never assumed.

- [ ] **Step 1: Push branch + open PR**

```bash
git push -u origin zos-397-async-capture
gh pr create --repo zosmaai/kosha --title "feat: async capture — 202 + durable queue (ZOS-397)" \
  --body "$(cat <<'EOF'
## What

ZOS-397: POST /api/capture now enqueues raw turns and returns 202 (<2s);
a background drain in instrumentation.ts runs the unchanged distill→validate→
remember pipeline. Spec: docs/superpowers/specs/2026-12-22-zos-397-async-capture-design.md

## Measured

p95 capture-completion: <FILL FROM RUN>ms (budget 2000ms) — **(self-reported)**,
run tag <RUN>, harness scripts/capture-metrics.sh against bench DB.

## Notes

- "Capture completion" (§C1) now means durable enqueue; memories land via the worker.
- Failures retry via the queue; after 5 attempts rows are marked failed (visible).

(ZOS-397)
EOF
)"
```

Merge style: merge commit (repo convention), never squash.

- [ ] **Step 2: Run the harness against a bench DB**

On devserver (tmux), with a bench-owned `KOSHA_DSN` and the deployed branch build:

```bash
KOSHA_DSN='<bench dsn>' bash scripts/capture-metrics.sh
```

Expected: `p95=...ms` ≤ 2000, gate exits 0, candidate dump shows the run's memories.
If p95 > 2000: stop and report per-call numbers — do not loosen the budget (deviation #2).

- [ ] **Step 3: Update PR body with real numbers**

Edit the PR body: replace `<FILL FROM RUN>` and `<RUN>` with the measured p95 and run tag.

- [ ] **Step 4: Merge + Linear**

Merge the PR (merge commit). Move ZOS-397 to Done in Linear with a comment linking the PR and the run.

- [ ] **Step 5: Report**

Notify the dispatching session: ZOS-397 merged, p95 number, launch gate open — held outbound submissions in `docs/launch/` (Glama listing, best-memory-plugins PR, awesome-mcp-servers PR, PH launch, demo.gif) are now submittable with the user's go-ahead. Do not submit anything without that go-ahead.

---

## Self-review notes

- Spec coverage: §1→Task 1, §2→Task 3, §3→Tasks 2+4, §4→Task 2, §5→Task 5, §6→Tasks 2+3+6. Out-of-scope items untouched.
- Type consistency: `QueueRow`/`CaptureOutcomeLite`/`DrainDeps` defined in Task 2 and used unchanged in Tasks 3–4; `enqueueCapture(db, entity, provenance, turns)` signature matches the route call and its test.
- Phase-boundary health: every task leaves tests green; DDL is additive and idempotent; route change is backward-compatible for its only client (sync.mjs ignores the body).