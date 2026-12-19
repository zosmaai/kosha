# Secret Store + opencode Capture (Phase 5 / D0 + C1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An encrypted-at-rest secret/config store (crypto helper + `secrets` table, env master key, DR offline-copy note) lands as the prerequisite for later config/backup phases, and opencode reaches live-capture parity with pi/claude — every turn becomes a gated memory inside the session — with the capture-precision and detached-latency metrics measured.

**Architecture:** D0 is a small `src/secrets.ts` module: AES-256-GCM via `node:crypto` (no dependency), master key from `KOSHA_SECRETS_KEY` env only (never a config file), one additive `secrets` table. C1 extends the existing opencode plugin: the same `session.status(idle)` trigger that ships sessions now also extracts the last turn and fires the engine's existing `capture --stdin` path detached — exactly mirroring pi's `captureDetached`. The metrics harness (`scripts/capture-metrics.sh`) times the real detached engine path per synthetic turn (p95 ≤ 2s gate) and dumps judge-accepted candidates for human precision sampling (≥ 0.9).

**Tech Stack:** TypeScript (ESM, Node 20+), `node:crypto` (AES-256-GCM), Postgres (pgvector), vitest (FakeDb — no live DB in tests), bash + psql for the metrics harness, opencode plugin SDK v1 (installed opencode 1.19.6, plugin SDK 1.14.20).

**Roadmap:** [docs/superpowers/roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md](../roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md)
**Phase:** Phase 5: Secret store + opencode capture (D0 + C1)
**Spec:** [docs/superpowers/specs/2026-12-18-kosha-growth-roadmap-design.md](../specs/2026-12-18-kosha-growth-roadmap-design.md) (§D0, §C1)
**Worktree:** `~/code/pi-packages/kosha-phase-5-secret-store-opencode` (branch `phase-5-secret-store-opencode-capture`)

---

## Context for the implementer

**Setup (before Task 1):**

```bash
cd ~/code/pi-packages/kosha
git worktree add ~/code/pi-packages/kosha-phase-5-secret-store-opencode -b phase-5-secret-store-opencode-capture main
cd ~/code/pi-packages/kosha-phase-5-secret-store-opencode
```

All commands below run in the worktree root.

**Current state (read these first):**

- `connectors/opencode/kosha-sync.ts` — the opencode plugin. One trigger: `session.status` with `status.type === "idle"` → `materializeAndShip()` (sessions-only today). It spawns the engine with `spawn("node", [ENGINE, ...])` because opencode runs plugins in a compiled bun (`process.execPath` is the opencode binary, not node). `ENGINE`/`EXPORT_DIR` come from `KOSHA_SYNC_ENGINE`/`KOSHA_SYNC_EXPORT_DIR` env or defaults. The `event` hook is typed loosely and cast (`event as { type: string; properties?: ... }`); imports are `import type { Plugin, PluginInput } from "@opencode-ai/plugin"` (type-only, erased at runtime).
- `connectors/sync.mjs` — the engine already has `capture --stdin`: reads `{prompt, reply, provenance}` JSON, truncates each side to 4000 chars, maps onto `{turns: [{role, text}], provenance}`, POSTs `/api/capture`. Fail-open: `KOSHA_SYNC_DISABLE` exits 0; api errors exit 0 silently. Unit-tested in `tests/connectors.test.ts` ("capture maps prompt/reply onto turns and dry-runs the POST").
- `connectors/pi/kosha.ts` — the parity reference. `captureDetached()` spawns `process.execPath` with `stdio: ["pipe", "ignore", "ignore"]`, `detached: true`, an EPIPE guard on `child.stdin`, `child.unref()`, all fail-open. pi tracks `lastPrompt` (before_agent_start) and `lastReply` (message_end) and fires once on `agent_settled`.
- `web/src/lib/capture.ts` — `POST /api/capture` → `captureTurns()`: distill → validate batch → per-chunk `remember()` with `provenance: { ...provenance, cwd: "", model: null, by: caller.entity, validation: "run" }`. The caller's `provenance.session_id` rides through to the stored rows (this is what the metrics script queries).
- `src/remember.ts` — judge-dedup: an identical-content capture gets `action: "duplicate"`, no new row. Double capture of the same turn is therefore harmless (one wasted judge call at worst).
- `src/schema.sql` — additive tables only (`entities`, `memories`, `upload_tokens`, `agent_tokens`, `backfilled_files`, `memory_edges`), all `CREATE TABLE IF NOT EXISTS`. `tests/migrate.test.ts` asserts specific tables with `toContain` — adding a new table does not break it.
- `src/db.ts` — `Db.query<T>(sql, params): Promise<T[]>` returns rows directly (not `{rows}`).
- `tests/fakes.ts` — `FakeDb(handler)`: records every `{sql, params}` call; `handler(sql, params)` returns rows.
- `scripts/proof.sh` — the established E2E-proof pattern: reads URL/token from `~/.config/kosha/sync.json`, requires `KOSHA_DSN` for teardown, cleanup is **supersession only** (never DELETE — the no-hard-deletes invariant).
- `docs/setup.md` §3 (Admin/server host) — where env vars and server-side ops are documented.

**Verified environment facts (do not re-derive):**

- Installed opencode is **1.19.6** (V1 line); plugin SDK in `~/.config/opencode/package.json` is **1.14.20**. V1 events `session.status`/`message.updated`/`message.part.updated` fire (the existing plugin already relies on `session.status(idle)` shipping sessions). V2's `session.execution.*` names do **not** apply here.
- `session.status(idle)` fires once per turn completion on v1 (busy→idle transition); provider retries emit `retry` status, not idle. `session.idle` is a *different* event type that also fires per idle — the plugin deliberately handles only `session.status` to avoid double ships. Keep that choice.
- `~/.config/kosha/sync.json` + installed engine `~/.config/kosha/sync.mjs` exist on this box (proof.sh prereqs hold).
- `opencode run <message>` is the non-interactive mode; plugins load unless `--pure`.

**Key invariants (do not break):**

- **No hard deletes.** Metrics-script cleanup supersedes rows; never `DELETE`.
- **Fail-open everywhere in connectors.** A capture/ship failure must never break opencode or the agent session.
- **Curated, not a firehose.** Capture stays judge-gated; the metrics harness uses synthetic turns only (the Phase 1 privacy rule: no real data in fixtures/scripts).
- **The master key never lives in a config file.** `KOSHA_SECRETS_KEY` is env-only; the DR offline copy is the single documented exception (spec §D0).

**Run tests:** `npm test` (root vitest, then web workspace). Single file: `npx vitest run tests/secrets.test.ts`. Typecheck: `npm run typecheck`.

**Baseline:** `npm test` and `npm run typecheck` are green on `main` (verified at plan time). The bench is **not** re-run in this phase (no recall changes); the Phase 4 arm table in the PR description remains the reference.

**Design deviations from the spec, deliberate:**

1. **The plugin glue gets no repo unit test.** `connectors/opencode/kosha-sync.ts` is a single-file plugin compiled by opencode's bun; `@opencode-ai/plugin` is not a repo dependency (adding it pulls `effect`/`zod`/`sdk` for a type-only import), and the file is outside `tsconfig` include (connectors are never typechecked in-repo — unchanged by this phase). The meaningful logic (prompt/reply → capture payload mapping) is engine-side and already unit-tested; the plugin's new code is ~25 lines of fail-open glue verified by the E2E step in Task 3 and the metrics harness in Task 4.
2. **The p95 gate reports; it does not auto-loosen.** If measured p95 exceeds 2s, the script prints per-call numbers and fails loudly; tightening latency (async judge, batched distill) is a follow-up decision, not a silent in-plan recalibration. (Unlike Phase 2's precision floor, the 2s budget is a product requirement, not a fixture artifact.)
3. **No dedup guard in the plugin.** `remember()`'s judge-dedup makes a double capture of the same turn harmless, and `session.status(idle)` fires once per turn on v1 — a module-state guard would be untested code protecting against a non-event.

---

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `src/secrets.ts` | Create | AES-256-GCM helpers, `loadSecretsKey`, `setSecret`/`getSecret` DB accessors |
| `tests/secrets.test.ts` | Create | Round-trip, no-plaintext-at-rest, tamper/wrong-key, env-key validation, FakeDb accessor tests |
| `src/schema.sql` | Modify | Additive `secrets` table |
| `docs/setup.md` | Modify | §3: `KOSHA_SECRETS_KEY` + DR offline-copy note |
| `connectors/opencode/kosha-sync.ts` | Modify | Live capture on the existing idle trigger (parity with pi) |
| `docs/connectors-runbook.md` | Modify | opencode coverage note: sessions + live capture |
| `scripts/capture-metrics.sh` | Create | p95 capture-completion latency gate + judge-accepted candidate dump + supersession cleanup |

---

### Task 1: D0 crypto helpers

**Files:**
- Create: `tests/secrets.test.ts`
- Create: `src/secrets.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/secrets.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { decryptSecret, encryptSecret, loadSecretsKey, SECRETS_KEY_ENV } from "../src/secrets";

const K = Buffer.from("a".repeat(64), "hex"); // 32-byte test key

describe("secrets crypto", () => {
  it("round-trips a value and never emits plaintext", () => {
    const blob = encryptSecret(K, "sa-key-plaintext");
    expect(blob).not.toContain("sa-key-plaintext");
    expect(decryptSecret(K, blob)).toBe("sa-key-plaintext");
  });

  it("uses a fresh iv per encryption", () => {
    expect(encryptSecret(K, "same")).not.toBe(encryptSecret(K, "same"));
  });

  it("rejects a wrong key and a tampered blob", () => {
    const blob = encryptSecret(K, "value");
    expect(() => decryptSecret(randomBytes(32), blob)).toThrow();
    const tampered = blob.slice(0, -4) + (blob.endsWith("A") ? "B" : "A");
    expect(() => decryptSecret(K, tampered)).toThrow();
  });

  it("loads a 64-hex master key from env and rejects everything else", () => {
    expect(loadSecretsKey({ [SECRETS_KEY_ENV]: "ab".repeat(32) })).toHaveLength(32);
    expect(loadSecretsKey({})).toThrow(/KOSHA_SECRETS_KEY/);
    expect(loadSecretsKey({ [SECRETS_KEY_ENV]: "zz" })).toThrow(/KOSHA_SECRETS_KEY/);
    expect(loadSecretsKey({ [SECRETS_KEY_ENV]: "ab".repeat(31) })).toThrow(/KOSHA_SECRETS_KEY/);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/secrets.test.ts`
Expected: FAIL — cannot resolve `../src/secrets` (module does not exist).

- [ ] **Step 3: Write the minimal implementation**

Create `src/secrets.ts`:

```ts
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const SECRETS_KEY_ENV = "KOSHA_SECRETS_KEY";

/** Master key: 32 bytes of hex from env. Env-only by design — the store's
 *  point is that plaintext and the key never share a config file (spec §D0). */
export function loadSecretsKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const raw = env[SECRETS_KEY_ENV] ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error(
      `kosha secrets: ${SECRETS_KEY_ENV} must be 64 hex chars (32 bytes); got ${raw === "" ? "no value" : "a malformed value"}`,
    );
  }
  return Buffer.from(raw, "hex");
}

/** AES-256-GCM envelope: base64(iv[12] ‖ authTag[16] ‖ ciphertext). */
export function encryptSecret(key: Buffer, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

export function decryptSecret(key: Buffer, blob: string): string {
  const raw = Buffer.from(blob, "base64");
  if (raw.length < 29) throw new Error("kosha secrets: blob is too short to be a valid envelope");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/secrets.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Typecheck and commit**

Run: `npm run typecheck`
Expected: clean.

```bash
git add src/secrets.ts tests/secrets.test.ts
git commit -m "feat: AES-256-GCM secret helpers with env master key (D0)"
```

---

### Task 2: D0 storage table, DB accessors, docs

**Files:**
- Modify: `src/schema.sql` (add the `secrets` table before the filtered-HNSW comment block)
- Modify: `src/secrets.ts` (append accessors)
- Modify: `tests/secrets.test.ts` (append accessor tests)
- Modify: `docs/setup.md` §3

- [ ] **Step 1: Write the failing accessor tests**

Append to `tests/secrets.test.ts` (add `FakeDb` import and the new function imports to the existing import lines):

```ts
// extend the imports at the top of the file:
// import { decryptSecret, encryptSecret, getSecret, loadSecretsKey, SECRETS_KEY_ENV, setSecret } from "../src/secrets";
// import { FakeDb } from "./fakes";

describe("secrets db accessors", () => {
  it("setSecret upserts the envelope — plaintext never appears in the recorded params", async () => {
    const db = new FakeDb();
    await setSecret(db, K, "google/service-account", "sa-key-plaintext");
    const call = db.calls[0];
    expect(call.sql).toContain("INSERT INTO secrets");
    expect(call.sql).toContain("ON CONFLICT (name) DO UPDATE");
    expect(JSON.stringify(call.params)).not.toContain("sa-key-plaintext");
  });

  it("setSecret refuses an empty value (keeps the decrypt length guard meaningful)", async () => {
    await expect(setSecret(new FakeDb(), K, "x", "")).rejects.toThrow(/empty/);
  });

  it("getSecret decrypts the row; a missing name is undefined", async () => {
    const blob = encryptSecret(K, "roundtrip-value");
    const db = new FakeDb((sql) => (sql.includes("FROM secrets") ? [{ blob }] : []));
    expect(await getSecret(db, K, "x")).toBe("roundtrip-value");
    expect(await getSecret(new FakeDb(), K, "x")).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/secrets.test.ts`
Expected: FAIL — `setSecret`/`getSecret` are not exported.

- [ ] **Step 3: Add the table to the schema**

In `src/schema.sql`, insert immediately before the `-- Filtered HNSW search (active-only, per entity) keeps scanning until it has k rows.` comment (the two-line comment above the `DO $$` block, ~line 81):

```sql
-- Encrypted secret/config store (Phase 5 / D0). Values are AES-256-GCM
-- envelopes (base64) under the KOSHA_SECRETS_KEY master key — env-only, never
-- in config files. Consumers (config API/CLI, backup sidecar) land in later
-- phases; the table and accessors are the D0 deliverable.
CREATE TABLE IF NOT EXISTS secrets (
  name       text PRIMARY KEY,
  blob       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
```

- [ ] **Step 4: Add the accessors**

Append to `src/secrets.ts` (add `import type { Db } from "./db";` to the imports):

```ts
/** Upsert an encrypted secret. Only the base64 envelope is a query parameter —
 *  the plaintext never reaches the row. */
export async function setSecret(db: Db, key: Buffer, name: string, value: string): Promise<void> {
  if (value === "") throw new Error("kosha secrets: refusing to store an empty value");
  await db.query(
    `INSERT INTO secrets (name, blob) VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET blob = EXCLUDED.blob, updated_at = now()`,
    [name, encryptSecret(key, value)],
  );
}

export async function getSecret(db: Db, key: Buffer, name: string): Promise<string | undefined> {
  const rows = await db.query<{ blob: string }>("SELECT blob FROM secrets WHERE name = $1", [name]);
  if (rows.length === 0) return undefined;
  return decryptSecret(key, rows[0].blob);
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/secrets.test.ts`
Expected: PASS (7 tests). Then `npm test` — full suite green (the migrate tests use `toContain` assertions; the new table does not disturb them).

- [ ] **Step 6: Document the key and the DR note**

In `docs/setup.md` §3 (Admin/server host), append after the recall-tuning paragraph:

```markdown
Secret store (D0): connector and backup credentials are encrypted at rest
(AES-256-GCM) in the `secrets` table under the `KOSHA_SECRETS_KEY` master key
(64 hex chars = 32 bytes). The key is **env-only** — it never goes in
settings files. Read/write through `src/secrets.ts` (`setSecret` / `getSecret`).
DR: keep one offline copy of the master key — after database loss the restore
sidecar needs it to decrypt destination credentials. (The full restore recipe
lands with the Phase 8 backup work; until then the offline key copy plus the
destination credentials are all the sidecar needs.)
```

- [ ] **Step 7: Typecheck and commit**

Run: `npm run typecheck`
Expected: clean.

```bash
git add src/schema.sql src/secrets.ts tests/secrets.test.ts docs/setup.md
git commit -m "feat: secrets table, set/get accessors, DR note (D0)"
```

---

### Task 3: C1 opencode live capture

**Files:**
- Modify: `connectors/opencode/kosha-sync.ts`
- Modify: `docs/connectors-runbook.md` (coverage note)

No repo unit test for the plugin file — see Deviation 1 in Context. Verification is the E2E step below plus the Task 4 harness.

- [ ] **Step 1: Add the turn extractor and detached capture to the plugin**

In `connectors/opencode/kosha-sync.ts`, add after the `EXPORT_DIR` const (before `materializeAndShip`):

```ts
interface MessageLike {
  info: { role: string };
  parts: { type: string; text?: string }[];
}

/** Last user text + last assistant text of a session — capture parity with
 *  pi's {prompt, reply}. Null when either side is missing or empty. */
function lastTurn(messages: MessageLike[]): { prompt: string; reply: string } | null {
  let prompt = "";
  let reply = "";
  for (const m of messages) {
    const text = m.parts
      .filter((p) => p.type === "text" && p.text?.trim())
      .map((p) => p.text!.trim())
      .join("\n");
    if (!text) continue;
    // no-text assistant turn keeps the previous reply (pairs it with the new prompt) — theoretical: idle fires once per turn.
    if (m.info.role === "user") prompt = text;
    else if (m.info.role === "assistant") reply = text;
  }
  return prompt && reply ? { prompt, reply } : null;
}

/** Detached live capture — mirrors pi's captureDetached (connectors/pi/kosha.ts).
 *  Same node-not-execPath rule as ship above, same EPIPE guard, same fail-open. */
async function liveCapture(client: PluginInput["client"], sessionID: string): Promise<void> {
  try {
    const res = await client.session.messages({ path: { id: sessionID } });
    const turn = lastTurn((res.data ?? []) as MessageLike[]);
    if (!turn) return;
    const child = spawn("node", [ENGINE, "capture", "--stdin"], {
      detached: true,
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.on("error", () => {});
    // A detached child that exits early (missing config, KOSHA_SYNC_DISABLE,
    // payload > pipe buffer) must not crash opencode.
    child.stdin!.on("error", () => {});
    child.stdin!.end(
      JSON.stringify({ ...turn, provenance: { machine: "opencode", session_id: sessionID } }),
    );
    child.unref();
  } catch {
    // fail-open: capture failures are invisible
  }
}
```

- [ ] **Step 2: Wire it into the idle trigger**

Replace the idle branch inside the `event` handler:

```ts
      if (e.type === "session.status" && e.properties?.status?.type === "idle" && e.properties.sessionID) {
        const sessionID = e.properties.sessionID;
        // Live capture fires first and never awaits: ship stays the blocking path.
        // Double capture of one turn is harmless — remember()'s judge dedups.
        void liveCapture(ctx.client, sessionID);
        await materializeAndShip(ctx.client, sessionID);
      }
```

- [ ] **Step 3: Update the runbook coverage note**

In `docs/connectors-runbook.md`, replace the opencode bullet under "What the full backup covers":

```markdown
- **opencode sessions** live in opencode's db, not plain files: opencode
  history is covered only once the opencode plugin is installed and has run
  (it materializes sessions on the idle event). Since Phase 5 the same plugin
  also captures turns **live** (parity with pi/claude): each idle turn is
  distilled and judge-gated into memory via the engine's `capture --stdin`
  path, detached — session shipping is unchanged.
```

- [ ] **Step 4: Full suite + typecheck**

Run: `npm test && npm run typecheck`
Expected: green (kosha-sync.ts is outside tsconfig include and has no repo test surface — unchanged; nothing else touched).

- [ ] **Step 5: E2E — one opencode turn becomes a gated memory in-session**

On this box (plugin file copied to the live plugin dir, engine + sync.json already installed):

The run tag lives in the prompt text only — the plugin writes opencode's **own** session id (`ses_…`) into `provenance.session_id`, so anchor verification and cleanup on that id, captured from the event stream (`--format json` dumps NDJSON; every event carries `sessionID`):

```bash
cp connectors/opencode/kosha-sync.ts ~/.config/opencode/plugin/kosha-sync.ts
cd /tmp && rm -rf oc-e2e && mkdir oc-e2e && cd oc-e2e
RUN_TAG="oc-e2e-$(date +%s)"
SID="$(opencode run --format json "Remember this for the capture test: Harborline Freight docks are numbered counter-clockwise from the office, and door 13 is the out-of-gauge bay (run tag: $RUN_TAG)." | grep -om1 '"sessionID":"[^"]*"' | cut -d'"' -f4)"
echo "session id: $SID"
```

If `SID` is empty the run died before session creation — check opencode's stderr; if the model call failed on provider quota, retry with `-m provider/model` for a working model.

Then verify (the engine writes detached, so give it a few seconds):

```bash
psql "$KOSHA_DSN" -tAc "SELECT content, provenance->>'machine' FROM memories WHERE provenance->>'session_id' = '$SID' AND status='active'"
```

Expected: at least one active row with `machine = opencode` whose content carries the dock fact (judge-gated — the fact is durable, so the validator should keep it; the run tag itself may not survive distillation, so don't filter on it; if the judge rejects, re-run once with a plainer phrasing before concluding failure).
Cleanup (supersession only, exact id — nothing else is touched):

```bash
psql "$KOSHA_DSN" -q -c "UPDATE memories SET status='superseded', updated_at=now() WHERE provenance->>'session_id' = '$SID' AND status='active'"
```

If `opencode run` does not fire the idle trigger (non-interactive quirk), re-verify once in the TUI (`opencode`, send the prompt, wait for idle) — the plugin path is identical; take the session id from the newest file in `~/.local/state/kosha/opencode-export/` (the plugin materializes every idle session).

- [ ] **Step 6: Commit**

```bash
git add connectors/opencode/kosha-sync.ts docs/connectors-runbook.md
git commit -m "feat: opencode live capture on the idle trigger, parity with pi (C1)"
```

---

### Task 4: C1 metrics harness

**Files:**
- Create: `scripts/capture-metrics.sh` (chmod +x)

The harness measures the **real detached path**: it spawns the installed engine exactly like the plugin does and times until the child exits (= capture completion). Precision is human-rated by design (spec §C1: "judge-accepted candidates rated as relevant by humans on samples"); the script prints the candidates, the reviewer rates them in the verification step below.

- [ ] **Step 1: Write the script**

Create `scripts/capture-metrics.sh`:

```bash
#!/usr/bin/env bash
# C1 capture metrics: p95 capture-completion latency on the detached engine
# path (budget 2s) + judge-accepted candidate dump for human precision
# sampling (budget >= 0.9 relevant).
# Prereqs: server deployed; ~/.config/kosha/sync.json (url + token); engine
# installed at ~/.config/kosha/sync.mjs; psql + KOSHA_DSN for cleanup.
# Synthetic turns only (fictional company) — the Phase 1 privacy rule.
set -euo pipefail
: "${KOSHA_DSN:?set KOSHA_DSN for the candidate dump + cleanup}"
ENGINE="$HOME/.config/kosha/sync.mjs"
SYNC_JSON="$HOME/.config/kosha/sync.json"
URL="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$SYNC_JSON','utf8')).koshaUrl)")"
TOKEN="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$SYNC_JSON','utf8')).token)")"
RUN="capture-metrics-$(date +%s)"

cleanup() {
  # Supersession only — never DELETE (no-hard-deletes invariant). A failed
  # supersede must be loud: leaked synthetic rows would stay in production recall.
  if ! psql "$KOSHA_DSN" -q -c "UPDATE memories SET status='superseded', updated_at=now() WHERE provenance->>'session_id' = '$RUN' AND status='active'" >/dev/null; then
    echo "CLEANUP FAILED: rows for $RUN may still be active — supersede them manually" >&2
    exit 1
  fi
}
trap cleanup EXIT

# An unreachable server makes the engine exit 0 (fail-open) and would measure
# latency as ~0 — never report that.
curl -sf -H "Authorization: Bearer $TOKEN" "$URL/api/whoami" >/dev/null \
  || { echo "server unreachable at $URL — aborting"; exit 1; }

# 16 synthetic turns (fictional "Harborline Freight"), one durable fact each.
turns=(
  "When does the dispatch board reset?|The dispatch board resets at 04:00 UTC daily; overdue loads roll into the next shift."
  "Who approves overtime at the Harborline depot?|Depot supervisors approve overtime up to 4 hours per week; beyond that needs the regional manager."
  "What is the retention window for cold-chain logs?|Cold-chain temperature logs are kept for 18 months to satisfy the pharma audit."
  "How do I flag a damaged container?|Flag damaged containers in the TMS with damage-code D12 before the load closes; photos attach to the claim."
  "When do driver settlements run?|Driver settlements run every Tuesday; GPS-verified miles must be submitted by Monday 18:00."
  "What radio channel is the night shift?|The night shift works channel 3; channel 1 is day operations only."
  "Where do customs documents go?|Customs documents go to the compliance share under /customs/{year}/{broker-ref}; nothing stays on local drives."
  "How often is the reefer fleet inspected?|Reefer units get a preventive inspection every 30 days or 15,000 miles, whichever comes first."
  "Who signs off on a rate exception?|Rate exceptions more than 8% below tariff need the pricing lead's sign-off in the TMS."
  "What is the escalation path for a stuck load?|Stuck loads escalate to the control tower after 30 minutes without a status update."
  "When does the fuel surcharge table update?|The fuel surcharge table updates the first Monday of each month from the DOE index."
  "How do I book a hazmat pickup?|Hazmat pickups need 24h notice, a plated driver, and the MSDS attached to the booking."
  "How are dock doors numbered?|Dock doors are numbered counter-clockwise from the office; door 13 is the out-of-gauge bay."
  "Who covers weekend dispatch?|Weekend dispatch rotates among the three senior controllers; the rota is pinned in #ops."
  "How long is undeliverable freight held?|Undeliverable freight is held 10 business days, then returns to origin or is scrapped per the customer contract."
  "What is the backup generator test schedule?|Backup generators at the DC run a load test every first Thursday at 10:00."
)

latencies=()
for turn in "${turns[@]}"; do
  prompt="${turn%%|*}"; reply="${turn#*|}"
  payload="$(node -e "console.log(JSON.stringify({prompt: process.argv[1], reply: process.argv[2], provenance: {machine: 'capture-metrics', session_id: process.argv[3]}}))" "$prompt" "$reply" "$RUN")"
  start="$(date +%s%N)"
  printf '%s' "$payload" | node "$ENGINE" capture --stdin
  end="$(date +%s%N)"
  latencies+=( $(( (end - start) / 1000000 )) )
done

# p95 = value at ceil(0.95 * n), 1-based (n=16 -> the maximum; conservative).
mapfile -t sorted < <(printf '%s\n' "${latencies[@]}" | sort -n)
idx=$(( (95 * ${#sorted[@]} + 99) / 100 ))
p95="${sorted[idx-1]}"
echo "capture-completion latency (ms): ${latencies[*]}"
echo "p95=${p95}ms (budget 2000ms)"
gate=0
[ "$p95" -le 2000 ] || { echo "GATE FAILED: p95 > 2000ms — report the per-call numbers; do not loosen the budget without a product decision."; gate=1; }

echo ""
echo "judge-accepted candidates (human precision sample — rate each relevant/not, need >= 0.9):"
psql "$KOSHA_DSN" -tAc "SELECT content FROM memories WHERE provenance->>'session_id' = '$RUN' AND status = 'active' ORDER BY created_at" | nl
echo ""
echo "run tag: $RUN (rows superseded on exit)"
exit "$gate"
```

- [ ] **Step 2: Syntax-check and commit the script**

Run: `bash -n scripts/capture-metrics.sh && chmod +x scripts/capture-metrics.sh`
Expected: no output, exit 0.

```bash
git add scripts/capture-metrics.sh
git commit -m "test: capture metrics harness — p95 latency gate + precision sample (C1)"
```

- [ ] **Step 3: Run the harness and record the numbers (verification, needs the deployed server)**

Run: `KOSHA_DSN=<dsn> bash scripts/capture-metrics.sh`
Expected output: per-call latencies, `p95=…ms (budget 2000ms)`, a numbered candidate list, cleanup confirmation. Exit 0 when p95 ≤ 2000.

- [ ] **Step 4: Human precision rating (manual)**

Rate every printed candidate relevant / not-relevant (they are synthetic Harborline facts; "relevant" = a real memory worth keeping). Compute the ratio; the gate is ≥ 0.9. Record both numbers (p95 and precision ratio) in the PR description. If **zero** candidates were stored, the precision metric is undefined — the turns were not judged worth keeping; rephrase toward plainer durable facts and re-run once before reporting.

- [ ] **Step 5: Final full check**

Run: `npm test && npm run typecheck`
Expected: green.

---

## Phase exit criteria

- [ ] `npm test` and `npm run typecheck` green on the branch.
- [ ] D0: round-trip encryption proven; no plaintext in DB rows (test-proven via recorded params); `secrets` table applied by `npm run migrate` (additive — existing tables untouched).
- [ ] D0 docs: `docs/setup.md` §3 documents `KOSHA_SECRETS_KEY` + the DR offline-copy note.
- [ ] C1: one opencode turn becomes a judge-gated memory **in-session** (E2E verified, `provenance.machine = opencode`); pi/claude behavior unchanged.
- [ ] C1 metrics: p95 ≤ 2s measured on the detached engine path and recorded; human precision sample ≥ 0.9 rated and recorded in the PR.
- [ ] Phase-boundary health: no changes to `src/llm.ts`, `src/remember.ts`, `src/validator.ts`, `web/src/lib/capture.ts`, or the pi/claude connectors; the `secrets` table is inert until later-phase consumers (C2/E1/D1/D2) land.
- [ ] PR opened against `main` (expect PR #14), description carries the metric numbers and the deliberate deviations.

## Out of scope (later phases — do not build here)

- Google Workspace personal-account connector (Phase 6, E2 — `google/` stays untouched).
- Dashboard secret/config UI (Phase 7, F2).
- Secrets config API/CLI surface (C2 — Phase 6; D0 ships the module + table only).
- Full DR restore recipe and backup sidecar (E1 — Phase 8; only the offline-key note lands now).
- Capture-latency optimization (async judge / batched distill) — only if the p95 gate misses, and then as a reported follow-up decision, not in-plan work.
- Bench re-run (no recall changes this phase).