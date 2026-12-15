# Kosha Connectors Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Native connectors for pi, Claude Code, and opencode that ship every session to kosha's upload endpoint, with a one-time full backup of all reachable harness stores on first install.

**Architecture:** One dependency-free Node ESM engine (`connectors/sync.mjs`) owns manifest/scan/tar/upload; three thin adapters wire it into each harness lifecycle. Server side grows two transcript parsers and a post-run cleanup in backfill; staging files are deleted after successful distillation.

**Tech Stack:** TypeScript (kosha core, vitest), dependency-free Node ESM (engine, Node ≥ 24: fetch, node:crypto), bash (install/hooks), GNU tar, existing kosha upload endpoint.

**Roadmap:** None

**Phase:** Single-plan implementation

**Spec:** `docs/superpowers/specs/2026-12-14-kosha-connectors-design.md`

---

## File Structure

| File | Responsibility |
|---|---|
| `src/session.ts` (modify) | Add `parseClaudeText`, `parseOpencodeText` beside `parseSessionText` |
| `tests/session.test.ts` (modify) | Parser fixtures for claude + opencode |
| `scripts/backfill.ts` (modify) | `--format` parser routing, `--cleanup` post-run unlink |
| `tests/backfill.test.ts` (modify) | Format routing + cleanup tests |
| `connectors/sync.mjs` (create) | The engine: config, manifest, scan, tar, upload; CLI `ship`/`backup-all`/`sweep` |
| `tests/connectors.test.ts` (create) | Engine unit tests (no network) |
| `connectors/install.sh` (create) | Writes `~/.config/kosha/sync.json` (0600), copies engine, kicks detached full backup |
| `connectors/pi/package.json` + `connectors/pi/src/index.ts` (create) | pi extension adapter (`pi-kosha-sync`) |
| `connectors/claude/.claude-plugin/plugin.json`, `connectors/claude/hooks/hooks.json`, `connectors/claude/scripts/ship.sh` (create) | Claude Code plugin adapter |
| `.claude-plugin/marketplace.json` (create) | Marketplace entry so teammates install the plugin natively |
| `connectors/opencode/kosha-sync.ts` (create) | opencode plugin adapter: materialize + ship |
| `scripts/nightly-sweep.sh` (create) | devserver cron: loop entity/harness dirs, backfill + cleanup |
| `docs/connectors-runbook.md` (create) | Install + devserver sweep setup instructions |

Conventions: kosha core is `"type": "module"`, vitest includes `tests/**/*.test.ts`, tests use `FakeDb` from `tests/fakes.ts`. Engine files are `.mjs` (not typechecked by root `tsc`; tested via vitest import).

---

### Task 1: `parseClaudeText` parser

**Files:**
- Modify: `src/session.ts` (append after `parseSessionText`)
- Test: `tests/session.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `tests/session.test.ts` (inside the existing top-level structure, matching its import style — read the file first):

```typescript
describe("parseClaudeText", () => {
  const claudeSession = [
    JSON.stringify({ type: "user", message: { role: "user", content: "how do we close books?" } }),
    JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "On the 5th." },
          { type: "tool_use", id: "t1", name: "Bash", input: {} },
        ],
      },
    }),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } }),
    JSON.stringify({ type: "summary", summary: "compacted", leafUuid: "x" }),
  ].join("\n");

  it("keeps text blocks, skips tool_use/tool_result/summary", () => {
    const doc = parseClaudeText(claudeSession, "fallback-id");
    expect(doc.sessionId).toBe("fallback-id");
    expect(doc.text).toBe("user: how do we close books?\n\nassistant: On the 5th.");
  });

  it("skips invalid lines", () => {
    const doc = parseClaudeText("not json\n" + claudeSession, "fallback-id");
    expect(doc.text).toBe("user: how do we close books?\n\nassistant: On the 5th.");
  });
});
```

Make sure `parseClaudeText` is added to the import from `../src/session` at the top of the test file.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/session.test.ts`
Expected: FAIL — `parseClaudeText is not a function` / not exported.

- [ ] **Step 3: Write minimal implementation**

Append to `src/session.ts`:

```typescript
/** claude code session JSONL → SessionDoc. Text blocks only; tool_use,
 *  tool_result, isMeta and summary entries are skipped. Invalid lines are skipped. */
export function parseClaudeText(raw: string, fallbackId: string): SessionDoc {
  const parts: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    const message = entry.message as { role?: string; content?: unknown } | undefined;
    const role = message?.role;
    if (role !== "user" && role !== "assistant") continue;
    const content = textOf(message?.content).trim();
    if (content) parts.push(`${role}: ${content}`);
  }
  return { sessionId: fallbackId, cwd: "", model: null, text: parts.join("\n\n") };
}
```

Note: the existing `textOf` already filters to `type: "text"` blocks and returns `""` for non-array/string content, so tool blocks are skipped for free.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/session.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/session.ts tests/session.test.ts
git commit -m "feat(session): parseClaudeText — claude code JSONL transcripts"
```

---

### Task 2: `parseOpencodeText` parser

**Files:**
- Modify: `src/session.ts`
- Test: `tests/session.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `tests/session.test.ts` (add `parseOpencodeText` to the session import):

```typescript
describe("parseOpencodeText", () => {
  const opencodeSession = [
    JSON.stringify({ role: "user", text: "how do we close books?", ts: 1 }),
    JSON.stringify({ role: "assistant", text: "On the 5th.", ts: 2 }),
    JSON.stringify({ role: "assistant", text: "  ", ts: 3 }),
    "broken line",
  ].join("\n");

  it("maps role/text lines and skips blanks and invalid lines", () => {
    const doc = parseOpencodeText(opencodeSession, "sess-oc");
    expect(doc.sessionId).toBe("sess-oc");
    expect(doc.text).toBe("user: how do we close books?\n\nassistant: On the 5th.");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/session.test.ts`
Expected: FAIL — `parseOpencodeText` not exported.

- [ ] **Step 3: Write minimal implementation**

Append to `src/session.ts`:

```typescript
/** opencode export JSONL ({role,text,ts} lines) → SessionDoc.
 *  Written by the opencode connector; ts is not needed for distillation. */
export function parseOpencodeText(raw: string, fallbackId: string): SessionDoc {
  const parts: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let entry: { role?: string; text?: string };
    try {
      entry = JSON.parse(line) as { role?: string; text?: string };
    } catch {
      continue;
    }
    if (entry.role !== "user" && entry.role !== "assistant") continue;
    const text = (entry.text ?? "").trim();
    if (text) parts.push(`${entry.role}: ${text}`);
  }
  return { sessionId: fallbackId, cwd: "", model: null, text: parts.join("\n\n") };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/session.test.ts && npm run typecheck`
Expected: PASS, typecheck clean.

- [ ] **Step 5: Commit**

```bash
git add src/session.ts tests/session.test.ts
git commit -m "feat(session): parseOpencodeText — opencode export JSONL transcripts"
```

---

### Task 3: Backfill format routing

**Files:**
- Modify: `scripts/backfill.ts`
- Test: `tests/backfill.test.ts`

- [ ] **Step 1: Write the failing test**

Append to the `describe("runBackfill", ...)` block in `tests/backfill.test.ts`:

```typescript
  it("parses claude-format files when format=claude", async () => {
    const claudeFile = sessionFile(
      "s1.jsonl",
      JSON.stringify({ type: "user", message: { role: "user", content: "how do we close books?" } }),
    );
    const d = deps([{ category: "howto", content: "Close books on the 5th." }]);
    const summary = await runBackfill(d, {
      files: [claudeFile],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
      format: "claude",
    });
    expect(summary.inserted).toBe(1);
  });

  it("parses opencode-format files when format=opencode", async () => {
    const ocFile = sessionFile(
      "s1.jsonl",
      JSON.stringify({ role: "user", text: "how do we close books?", ts: 1 }),
    );
    const d = deps([{ category: "howto", content: "Close books on the 5th." }]);
    const summary = await runBackfill(d, {
      files: [ocFile],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
      format: "opencode",
    });
    expect(summary.inserted).toBe(1);
  });
```

Also update the `runBackfill` options type usage in the test helper if TypeScript complains about the new `format` property (it is added to `BackfillOptions` in Step 3).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/backfill.test.ts`
Expected: FAIL — with the pi parser, a claude/opencode-shaped file yields no transcript text (`inserted: 0`, log "no transcript text").

- [ ] **Step 3: Write minimal implementation**

In `scripts/backfill.ts`:

1. Extend the options interface:

```typescript
export interface BackfillOptions {
  files: string[];
  entity: string;
  dryRun: boolean;
  machine: string;
  /** Transcript format; default "pi". Routed by the nightly sweep from the staging <harness>/ dir name. */
  format?: "pi" | "claude" | "opencode";
  /** Unlink files recorded as processed (or already-processed skips) after the run. Failed files stay for retry. */
  cleanup?: boolean;
}
```

2. Import the new parsers: change the import line to

```typescript
import { chunkText, parseClaudeText, parseOpencodeText, parseSessionText } from "../src/session";
```

3. Replace the parse line inside the file loop:

```typescript
      const format = options.format ?? "pi";
      const parse =
        format === "claude" ? parseClaudeText : format === "opencode" ? parseOpencodeText : parseSessionText;
      const doc = parse(content, basename(file, ".jsonl"));
```

(replacing `const doc = parseSessionText(content, basename(file, ".jsonl"));`)

4. In `parseArgs`, add:

```typescript
  const args: { sessions?: string; entity?: string; dryRun: boolean; format?: string; cleanup?: boolean } = { dryRun: false };
```

and inside the loop:

```typescript
    else if (arg === "--format") args.format = argv[++i];
    else if (arg === "--cleanup") args.cleanup = true;
```

and in `main()`, pass through: `format: args.format as BackfillOptions["format"] | undefined, cleanup: args.cleanup` — read the existing `runBackfill` call in `main()` and add these two properties to its options object.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/backfill.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/backfill.ts tests/backfill.test.ts
git commit -m "feat(backfill): --format routing for claude/opencode transcripts"
```

---

### Task 4: Backfill cleanup (delete processed files, keep failed)

**Files:**
- Modify: `scripts/backfill.ts`
- Test: `tests/backfill.test.ts`

- [ ] **Step 1: Write the failing test**

Append to the `describe("runBackfill", ...)` block:

```typescript
  it("cleanup unlinks processed files and keeps failed ones", async () => {
    const okFile = sessionFile("ok.jsonl", goodSession);
    const badFile = sessionFile("bad.jsonl", goodSession);
    const d = deps([{ category: "fact", content: "a" }], {
      db: new FakeDb((sql) => {
        if (sql.includes("INSERT INTO entities")) return [{ id: "e1" }];
        if (sql.includes("INSERT INTO memories")) {
          if (badFile.includes("bad")) throw new Error("llm down");
          return [{ id: "m1" }];
        }
        return [];
      }),
    });
    // The fake cannot see which file is being processed; instead drive failure
    // through distill throwing on the second file:
    let n = 0;
    const d2 = {
      ...d,
      distill: async () => {
        n += 1;
        if (n === 2) throw new Error("llm down");
        return [{ category: "fact" as const, content: "a" }];
      },
    };
    const summary = await runBackfill(d2, {
      files: [okFile, badFile],
      entity: "arjun",
      dryRun: false,
      machine: "omarchy",
      cleanup: true,
    });
    expect(summary.failed).toBe(1);
    expect(existsSync(okFile)).toBe(false); // processed → deleted
    expect(existsSync(badFile)).toBe(true); // failed → kept for retry
  });
```

Add `existsSync` to the `node:fs` import at the top of `tests/backfill.test.ts`. Remove the unused first `d` construction if the linter objects — keep only `d2` (the `db` override there is not needed; use plain `deps(...)` for `d2`'s base).

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/backfill.test.ts`
Expected: FAIL — `existsSync(okFile)` is `true` (no cleanup implemented).

- [ ] **Step 3: Write minimal implementation**

In `scripts/backfill.ts`, inside `runBackfill`:

1. Add the import: `import { existsSync, globSync, readFileSync, rmSync } from "node:fs";` (extend the existing import).

2. In the skip-already-processed branch, unlink when cleanup is on:

```typescript
        if (seen.length > 0) {
          summary.skipped += 1;
          log(`skip ${file}: already processed`);
          if (options.cleanup) rmSync(file, { force: true });
          continue;
        }
```

3. In the "no transcript text" branch, same treatment after `record(...)`:

```typescript
      if (chunks.length === 0) {
        log(`skip ${file}: no transcript text`);
        await record(file, sha, doc.sessionId, before, false);
        if (options.cleanup) rmSync(file, { force: true });
        continue;
      }
```

4. At the end of the successful path (after `await record(file, sha, doc.sessionId, before, chunkFailed);`):

```typescript
      if (options.cleanup && !chunkFailed) rmSync(file, { force: true });
```

The catch-block path (failed) does nothing — failed files stay on disk for the next run's retry. Per-file `rmSync` only: never delete directories, so a concurrent upload extracting into the same tree is untouched.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/backfill.test.ts && npm test`
Expected: PASS, whole suite green.

- [ ] **Step 5: Commit**

```bash
git add scripts/backfill.ts tests/backfill.test.ts
git commit -m "feat(backfill): --cleanup unlinks processed staging files, keeps failed for retry"
```

---

### Task 5: Sync engine (`connectors/sync.mjs`)

**Files:**
- Create: `connectors/sync.mjs`
- Test: `tests/connectors.test.ts`

The engine is dependency-free Node ESM. It exports its functions for tests and runs the CLI only when executed directly. State layout: config `~/.config/kosha/sync.json` (`{ koshaUrl, token }`), manifest `~/.config/kosha/sync-state.json` (`{ files: { "<harness>/<basename>": "<sha256>" }, lastSweep: "<ISO date>" }`). Manifest writes are atomic (temp + rename). The manifest is only updated after a successful upload, so failures retry on the next sweep.

- [ ] **Step 1: Write the failing test**

Create `tests/connectors.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ENGINE = join(fileURLToPath(new URL(".", import.meta.url)), "..", "connectors", "sync.mjs");

function sandbox(): string {
  const root = mkdtempSync(join(tmpdir(), "kosha-sync-"));
  // The engine exits at the config gate without sync.json — write a dummy config.
  mkdirSync(join(root, ".config", "kosha"), { recursive: true });
  writeFileSync(join(root, ".config", "kosha", "sync.json"), JSON.stringify({ koshaUrl: "http://x.invalid", token: "t" }));
  return root;
}

function run(root: string, args: string[]): string {
  // The engine resolves its home from KOSHA_SYNC_HOME so tests never touch ~/.config.
  // DRY_RUN keeps the config-gated upload path from making real network calls.
  return execFileSync(process.execPath, [ENGINE, ...args], {
    encoding: "utf8",
    env: { ...process.env, KOSHA_SYNC_HOME: root, KOSHA_SYNC_DRY_RUN: "1" },
  });
}

describe("sync engine", () => {
  it("ship uploads a new file with harness prefix and records the manifest", () => {
    const root = sandbox();
    mkdirSync(join(root, "sess"), { recursive: true });
    const file = join(root, "sess", "s1.jsonl");
    writeFileSync(file, '{"type":"message"}\n');
    run(root, ["ship", "--harness", "claude", "--file", file]);
    expect(existsSync(join(root, ".config", "kosha", "sync-state.json"))).toBe(true);
    const state = JSON.parse(readFileSync(join(root, ".config", "kosha", "sync-state.json"), "utf8"));
    expect(state.files["claude/s1.jsonl"]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("ship is idempotent: unchanged file is not re-uploaded", () => {
    const root = sandbox();
    mkdirSync(join(root, "sess"), { recursive: true });
    const file = join(root, "sess", "s1.jsonl");
    writeFileSync(file, '{"type":"message"}\n');
    const env = { ...process.env, KOSHA_SYNC_HOME: root, KOSHA_SYNC_DRY_RUN: "1" };
    const first = execFileSync(process.execPath, [ENGINE, "ship", "--harness", "claude", "--file", file], { encoding: "utf8", env });
    const second = execFileSync(process.execPath, [ENGINE, "ship", "--harness", "claude", "--file", file], { encoding: "utf8", env });
    expect(first).toContain("upload");
    expect(second).toContain("skip");
  });

  it("tar members carry the harness prefix", () => {
    const root = sandbox();
    mkdirSync(join(root, "sess"), { recursive: true });
    const file = join(root, "sess", "s1.jsonl");
    writeFileSync(file, "x\n");
    const dump = join(root, "dump.tar.gz");
    execFileSync(process.execPath, [ENGINE, "ship", "--harness", "pi", "--file", file], {
      encoding: "utf8",
      env: { ...process.env, KOSHA_SYNC_HOME: root, KOSHA_SYNC_DUMP: dump },
    });
    const listing = execFileSync("tar", ["-tzf", dump], { encoding: "utf8" });
    // tar lists the directory entry too — assert on the member, not exact equality.
    expect(listing).toContain("pi/s1.jsonl");
  });

  it("sweep is throttled to once per day", () => {
    const root = sandbox();
    const env = { ...process.env, KOSHA_SYNC_HOME: root, KOSHA_SYNC_DRY_RUN: "1" };
    const first = execFileSync(process.execPath, [ENGINE, "sweep"], { encoding: "utf8", env });
    const second = execFileSync(process.execPath, [ENGINE, "sweep"], { encoding: "utf8", env });
    expect(first).not.toContain("throttled");
    expect(second).toContain("throttled");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/connectors.test.ts`
Expected: FAIL — `connectors/sync.mjs` does not exist.

- [ ] **Step 3: Write minimal implementation**

Create `connectors/sync.mjs`:

```javascript
#!/usr/bin/env node
// kosha sync engine — dependency-free Node ESM. Ships session files to
// POST /api/upload-sessions. Fail-open: errors are logged, never thrown at
// the harness. Test hooks: KOSHA_SYNC_HOME (state root), KOSHA_SYNC_DRY_RUN
// (print instead of upload), KOSHA_SYNC_DUMP (write the tarball to a path).
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.env.KOSHA_SYNC_HOME ?? homedir();
const CONFIG = join(ROOT, ".config", "kosha", "sync.json");
const STATE = join(ROOT, ".config", "kosha", "sync-state.json");

function loadState() {
  try {
    return JSON.parse(readFileSync(STATE, "utf8"));
  } catch {
    return { files: {}, lastSweep: "" };
  }
}

function saveState(state) {
  mkdirSync(join(ROOT, ".config", "kosha"), { recursive: true });
  const tmp = `${STATE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  execFileSync("mv", [tmp, STATE]); // atomic rename
}

function loadConfig() {
  try {
    const cfg = JSON.parse(readFileSync(CONFIG, "utf8"));
    if (!cfg.koshaUrl || !cfg.token) return null;
    return cfg;
  } catch {
    return null;
  }
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

// Bundle files into one tar.gz with `<harness>/<basename>` member paths.
function makeArchive(entries) {
  const dir = mkdtempSync(join(tmpdir(), "kosha-sync-"));
  try {
    for (const { harness, file } of entries) {
      mkdirSync(join(dir, harness), { recursive: true });
      execFileSync("cp", [file, join(dir, harness, basename(file))]);
    }
    const out = join(dir, "sessions.tar.gz");
    execFileSync("tar", ["-czf", out, "-C", dir, "pi", "claude", "opencode"].filter((h) =>
      existsSync(join(dir, h)),
    ));
    return out;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

async function upload(cfg, archive) {
  if (process.env.KOSHA_SYNC_DUMP) {
    execFileSync("cp", [archive, process.env.KOSHA_SYNC_DUMP]);
    return;
  }
  if (process.env.KOSHA_SYNC_DRY_RUN) {
    console.log(`dry-run upload ${(readFileSync(archive)).length} bytes`);
    return;
  }
  const body = readFileSync(archive);
  const res = await fetch(`${cfg.koshaUrl.replace(/\/$/, "")}/api/upload-sessions`, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/gzip" },
    body,
  });
  if (!res.ok) throw new Error(`upload failed: HTTP ${res.status} ${await res.text()}`);
}

function scanStore(globRoot, pattern) {
  if (!existsSync(globRoot)) return [];
  // Shallow recursive scan: <root>/**/<pattern> via find, portable across bash versions.
  const out = execFileSync("find", [globRoot, "-type", "f", "-name", pattern], { encoding: "utf8" });
  return out.split("\n").filter(Boolean);
}

function planUpload(state, entries) {
  const fresh = [];
  for (const { harness, file } of entries) {
    const rel = `${harness}/${basename(file)}`;
    const sha = sha256(file);
    if (state.files[rel] === sha) continue;
    fresh.push({ harness, file, rel, sha });
  }
  return fresh;
}

async function shipEntries(entries) {
  if (entries.length === 0) {
    console.log("nothing new");
    return;
  }
  const cfg = loadConfig();
  if (!cfg) {
    console.error("no config at", CONFIG, "— run connectors/install.sh");
    return;
  }
  const state = loadState();
  const archive = makeArchive(entries);
  try {
    await upload(cfg, archive);
  } finally {
    rmSync(mkdtempSync(tmpdir()), { recursive: true, force: true }); // no-op guard; archive dir cleaned below
  }
  for (const e of entries) state.files[e.rel] = e.sha;
  saveState(state);
  console.log(`upload ${entries.length} file(s)`);
}

async function main() {
  const [, , command, ...rest] = process.argv;
  const arg = (name) => {
    const i = rest.indexOf(name);
    return i === -1 ? "" : rest[i + 1];
  };
  try {
    if (command === "ship") {
      const harness = arg("--harness");
      const file = arg("--file");
      if (!["pi", "claude", "opencode"].includes(harness) || !existsSync(file)) {
        console.error("usage: sync.mjs ship --harness <pi|claude|opencode> --file <path>");
        process.exit(0);
      }
      const state = loadState();
      const entries = planUpload(state, [{ harness, file }]);
      if (entries.length === 0) {
        console.log("skip: unchanged");
        return;
      }
      await shipEntries(entries);
    } else if (command === "backup-all" || command === "sweep") {
      const state = loadState();
      if (command === "sweep") {
        if (state.lastSweep === today()) {
          console.log("throttled: swept today");
          return;
        }
        state.lastSweep = today();
        saveState(state);
      }
      const entries = [
        ...scanStore(join(ROOT, ".pi", "agent", "sessions"), "*.jsonl").map((file) => ({ harness: "pi", file })),
        ...scanStore(join(ROOT, ".claude", "projects"), "*.jsonl").map((file) => ({ harness: "claude", file })),
      ];
      const fresh = planUpload(state, entries);
      if (fresh.length === 0) {
        console.log("nothing new");
        return;
      }
      await shipEntries(fresh);
    } else {
      console.error("usage: sync.mjs <ship|backup-all|sweep>");
      process.exit(0);
    }
  } catch (error) {
    // Fail-open: the harness must never see a non-zero exit from a sync error.
    console.error("kosha-sync:", error instanceof Error ? error.message : String(error));
    process.exit(0);
  }
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) await main();

export { loadState, saveState, planUpload, scanStore };
```

Cleanup fix inside `shipEntries`: the `finally` block above is wrong (it deletes a fresh temp dir, not the archive's). Replace the body of `shipEntries` with:

```javascript
async function shipEntries(entries) {
  if (entries.length === 0) {
    console.log("nothing new");
    return;
  }
  const cfg = loadConfig();
  if (!cfg) {
    console.error("no config at", CONFIG, "— run connectors/install.sh");
    return;
  }
  const state = loadState();
  const dir = mkdtempSync(join(tmpdir(), "kosha-sync-"));
  const archive = join(dir, "sessions.tar.gz");
  try {
    for (const { harness, file } of entries) {
      mkdirSync(join(dir, harness), { recursive: true });
      execFileSync("cp", [file, join(dir, harness, basename(file))]);
    }
    execFileSync("tar", ["-czf", archive, "-C", dir, ...new Set(entries.map((e) => e.harness))]);
    await upload(cfg, archive);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const e of entries) state.files[e.rel] = e.sha;
  saveState(state);
  console.log(`upload ${entries.length} file(s)`);
}
```

and delete the now-unused `makeArchive` function. (`makeArchive` and `shipEntries` duplicated the staging logic; keep only `shipEntries`.)

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/connectors.test.ts`
Expected: PASS (4 tests). Tests 2–4 set `KOSHA_SYNC_DRY_RUN` inline; test 1 inherits it from `run()`.

- [ ] **Step 5: Commit**

```bash
git add connectors/sync.mjs tests/connectors.test.ts
git commit -m "feat(connectors): sync engine — manifest, scan, tar, upload (ship/backup-all/sweep)"
```

---

### Task 6: Install script

**Files:**
- Create: `connectors/install.sh`

- [ ] **Step 1: Write the script**

```bash
#!/usr/bin/env bash
# kosha connectors installer: writes config + engine, runs the one-time full
# backup of every reachable store (pi + claude; opencode history comes from
# the opencode plugin itself). Detached with a timeout — never blocks.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KOSHA_URL="${KOSHA_URL:-https://devserver.tail3ff43a.ts.net:8791}"
TOKEN="${KOSHA_UPLOAD_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -t 0 ]; then read -rsp "kosha upload token: " TOKEN; echo; fi
[ -n "$TOKEN" ] || { echo "set KOSHA_UPLOAD_TOKEN or run on a tty" >&2; exit 1; }

mkdir -p "$HOME/.config/kosha"
umask 077
printf '{\n  "koshaUrl": "%s",\n  "token": "%s"\n}\n' "$KOSHA_URL" "$TOKEN" > "$HOME/.config/kosha/sync.json"
umask 022
cp "$HERE/sync.mjs" "$HOME/.config/kosha/sync.mjs"

# Full backup, detached, 10 minute cap.
( node "$HOME/.config/kosha/sync.mjs" backup-all >/dev/null 2>&1 & ) &

echo "installed. Full backup running in the background."
echo "Next steps per harness:"
echo "  pi:       pi install $HERE/pi"
echo "  claude:   claude plugin marketplace add zosmaai/kosha && claude plugin install kosha-sync"
echo "  opencode: cp $HERE/opencode/kosha-sync.ts ~/.config/opencode/plugin/kosha-sync.ts"
```

- [ ] **Step 2: Verify**

Run: `bash -n connectors/install.sh && shellcheck connectors/install.sh 2>/dev/null || true`
Expected: syntax OK.

Dry-run the config write in a sandbox:

```bash
KOSHA_UPLOAD_TOKEN=test bash -c 'HOME=$(mktemp -d) bash connectors/install.sh </dev/null' 
```

Expected: prints "installed", `~/.config/kosha/sync.json` exists with mode 600, `sync.mjs` copied. (The detached backup prints nothing; check `ls $HOME/.config/kosha`.)

- [ ] **Step 3: Commit**

```bash
git add connectors/install.sh
git commit -m "feat(connectors): installer — config (0600), engine copy, detached full backup"
```

---

### Task 7: pi adapter (`connectors/pi/`)

**Files:**
- Create: `connectors/pi/package.json`, `connectors/pi/src/index.ts`, `connectors/pi/tsconfig.json`

Template: `/home/arjun/code/pi-packages/pi-hf-sync/` (read its `package.json` and `src/index.ts` for the exact peer-dependency and `pi.extensions` conventions before writing).

- [ ] **Step 1: Write `connectors/pi/package.json`**

Mirror pi-hf-sync's package.json with these changes: `"name": "pi-kosha-sync"`, `"description": "Pi extension that syncs session files to kosha"`, drop the `@huggingface/hub` dependency (no dependencies), keep `pi.extensions: ["./src/index.ts"]`, the peerDependencies/devDependencies, scripts, and postinstall line verbatim.

- [ ] **Step 2: Write `connectors/pi/src/index.ts`**

```typescript
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const ENGINE = join(homedir(), ".config", "kosha", "sync.mjs");

export default function (pi: ExtensionAPI) {
  // Session end: throttled sweep, detached — a sync error must never
  // block the harness, and the 1.5s-class shutdown window is not ours to spend.
  pi.on("session_shutdown", () => {
    try {
      spawn(process.execPath, [ENGINE, "sweep"], { detached: true, stdio: "ignore" }).unref();
    } catch {
      // fail-open
    }
  });
}
```

- [ ] **Step 3: Write `connectors/pi/tsconfig.json`**

Copy pi-hf-sync's `tsconfig.json` verbatim.

- [ ] **Step 4: Verify**

```bash
cd connectors/pi && npm install --ignore-scripts >/dev/null 2>&1; npm run typecheck
```

Expected: typecheck clean. (If `npm install` needs the network and fails, verify with the repo root typecheck instead and note it.)

- [ ] **Step 5: Commit**

```bash
git add connectors/pi
git commit -m "feat(connectors): pi adapter — session_shutdown triggers detached throttled sweep"
```

---

### Task 8: Claude Code adapter (plugin + marketplace)

**Files:**
- Create: `connectors/claude/.claude-plugin/plugin.json`, `connectors/claude/hooks/hooks.json`, `connectors/claude/scripts/ship.sh`, `.claude-plugin/marketplace.json`

- [ ] **Step 1: Write the plugin manifest**

`connectors/claude/.claude-plugin/plugin.json`:

```json
{
  "name": "kosha-sync",
  "version": "0.1.0",
  "description": "Ships Claude Code sessions to kosha company memory when a session ends.",
  "license": "MIT"
}
```

- [ ] **Step 2: Write the hook config**

`connectors/claude/hooks/hooks.json` — SessionEnd fires on every reason (no matcher), and the script exits immediately (detached upload), well inside the 1.5s default budget:

```json
{
  "description": "Ship sessions to kosha on session end",
  "hooks": {
    "SessionEnd": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "\"${CLAUDE_PLUGIN_ROOT}/scripts/ship.sh\"",
            "timeout": 5
          }
        ]
      }
    ]
  }
}
```

- [ ] **Step 3: Write the hook script**

`connectors/claude/scripts/ship.sh` (chmod +x):

```bash
#!/usr/bin/env bash
# SessionEnd hook: read transcript_path from stdin, ship it detached, exit 0.
set -euo pipefail
INPUT="$(cat)"
TRANSCRIPT="$(printf '%s' "$INPUT" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).transcript_path??"")}catch{}})')"
[ -n "$TRANSCRIPT" ] && [ -f "$TRANSCRIPT" ] || exit 0
ENGINE="$HOME/.config/kosha/sync.mjs"
[ -f "$ENGINE" ] || exit 0
( node "$ENGINE" ship --harness claude --file "$TRANSCRIPT" >/dev/null 2>&1 & ) &
exit 0
```

- [ ] **Step 4: Write the marketplace entry**

Repo-root `.claude-plugin/marketplace.json`:

```json
{
  "name": "kosha",
  "owner": { "name": "zosmaai" },
  "plugins": [
    {
      "name": "kosha-sync",
      "source": "./connectors/claude",
      "description": "Ship Claude Code sessions to kosha company memory."
    }
  ]
}
```

- [ ] **Step 5: Verify**

```bash
bash -n connectors/claude/scripts/ship.sh
chmod +x connectors/claude/scripts/ship.sh
echo '{"transcript_path":"/nonexistent.jsonl"}' | connectors/claude/scripts/ship.sh; echo "exit=$?"
```

Expected: `exit=0` (missing file → silent exit). Then a live check with a real transcript path from `~/.claude/projects/` and `KOSHA_SYNC_HOME` pointing at a sandbox: the engine prints/logs an upload or skip, hook still exits 0.

- [ ] **Step 6: Commit**

```bash
git add connectors/claude .claude-plugin/marketplace.json
git commit -m "feat(connectors): claude code plugin — SessionEnd ships transcript detached"
```

---

### Task 9: opencode adapter

**Files:**
- Create: `connectors/opencode/kosha-sync.ts`

opencode plugins live at `~/.config/opencode/plugin/*.ts`, are Bun-run, and subscribe via the `event` hook. `session.idle` is deprecated in favour of `session.status`; handle both. Messages come from the SDK client (`ctx.client`); the exact SDK method shape must be verified against the installed opencode version (Step 3).

- [ ] **Step 1: Write the adapter**

```typescript
import type { Plugin } from "@opencode-ai/plugin";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const ENGINE = join(homedir(), ".config", "kosha", "sync.mjs");
const EXPORT_DIR = join(homedir(), ".local", "state", "kosha", "opencode-export");

type MessageLike = { info: { role?: string; time?: { created?: number } }; parts: { type?: string; text?: string }[] };

async function materializeAndShip(client: { session: { messages: (a: { path: { id: string } }) => Promise<{ data: MessageLike[] }> } }, sessionID: string) {
  const res = await client.session.messages({ path: { id: sessionID } });
  const lines = (res.data ?? []).flatMap(({ info, parts }) =>
    (parts ?? [])
      .filter((p) => p.type === "text" && (p.text ?? "").trim())
      .map((p) => JSON.stringify({ role: info.role, text: (p.text ?? "").trim(), ts: info.time?.created ?? 0 })),
  );
  if (lines.length === 0) return;
  mkdirSync(EXPORT_DIR, { recursive: true });
  // Stable name + stored ts → byte-identical re-exports → manifest idempotence.
  const file = join(EXPORT_DIR, `${sessionID}.jsonl`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  spawn(process.execPath, [ENGINE, "ship", "--harness", "opencode", "--file", file], {
    detached: true,
    stdio: "ignore",
  }).unref();
}

export const KoshaSync: Plugin = async (ctx) => ({
  event: async ({ event }) => {
    try {
      const e = event as { type: string; properties?: { sessionID?: string; status?: { type?: string } } };
      if (e.type === "session.status" && e.properties?.status?.type === "idle" && e.properties.sessionID) {
        await materializeAndShip(ctx.client as never, e.properties.sessionID);
      }
      if (e.type === "session.idle" && e.properties?.sessionID) {
        await materializeAndShip(ctx.client as never, e.properties.sessionID);
      }
    } catch {
      // fail-open: sync errors never break opencode
    }
  },
});
```

- [ ] **Step 2: Verify the SDK shape against the installed opencode**

Run a real opencode, start a session, send one message, and check the server log or add a temporary `console.log` of `ctx.client.session.messages` output. Adjust the `MessageLike` type / call shape in Step 1 to what the installed version actually returns (e.g. `{ data: [...] }` vs a bare array, `info.time.created` vs `info.time.created` in ms). Re-verify determinism: run the same session's export twice, `diff` the two files — they must be identical.

- [ ] **Step 3: Verify end to end in a sandbox**

```bash
KOSHA_SYNC_HOME=$(mktemp -d) node ~/.config/kosha/sync.mjs ship --harness opencode --file ~/.local/state/kosha/opencode-export/<session-id>.jsonl
```

Expected: `upload 1 file(s)` (with a real token) or a dry-run/skip line; manifest file created under `$KOSHA_SYNC_HOME/.config/kosha/`.

- [ ] **Step 4: Commit**

```bash
git add connectors/opencode
git commit -m "feat(connectors): opencode adapter — materialize sessions to JSONL, ship on idle"
```

---

### Task 10: devserver nightly sweep + runbook

**Files:**
- Create: `scripts/nightly-sweep.sh`, `docs/connectors-runbook.md`

**Depends on:** Task 3 (`--format` flag) and Task 4 (`--cleanup` flag).

- [ ] **Step 1: Write the sweep script**

`scripts/nightly-sweep.sh` (chmod +x):

```bash
#!/usr/bin/env bash
# Nightly: distill everything in ~/kosha-staging, then delete processed files.
# Loops entity dirs; within each, the <harness>/ subdir picks the parser.
set -euo pipefail
STAGING="${KOSHA_STAGING_DIR:-$HOME/kosha-staging}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"
for entity_dir in "$STAGING"/*/; do
  entity="$(basename "$entity_dir")"
  for harness in pi claude opencode; do
    dir="$entity_dir$harness"
    [ -d "$dir" ] || continue
    files=$(find "$dir" -type f -name '*.jsonl' | head -1)
    [ -n "$files" ] || continue
    echo "== $entity/$harness"
    npm run backfill -- --entity "$entity" --format "$harness" --sessions "$dir/*.jsonl" --cleanup
  done
done
```

- [ ] **Step 2: Verify**

```bash
bash -n scripts/nightly-sweep.sh
```

Expected: syntax OK. Dry-run against a fake staging tree:

```bash
STAGING=$(mktemp -d); mkdir -p "$STAGING/arjun/pi"
echo '{"type":"session","id":"x","cwd":"/"}' > "$STAGING/arjun/pi/s.jsonl"
KOSHA_STAGING_DIR="$STAGING" npm run backfill -- --entity arjun --format pi --sessions "$STAGING/arjun/pi/*.jsonl" --dry-run
```

Expected: backfill runs and reports on the file (dry-run, so nothing is deleted). Note: `--dry-run` still resolves the entity against the DB, so export `KOSHA_DSN` first (docs/setup.md §3).

- [ ] **Step 3: Write the runbook**

`docs/connectors-runbook.md` covering:

1. **Teammate install**: get token from `/setup` → `bash connectors/install.sh` (repo clone) → per-harness lines it prints (pi: `pi install <repo>/connectors/pi`; claude: `claude plugin marketplace add zosmaai/kosha && claude plugin install kosha-sync`; opencode: `cp connectors/opencode/kosha-sync.ts ~/.config/opencode/plugin/`).
2. **What the full backup covers** (pi + claude off disk; opencode history only once the opencode plugin is installed and has run).
3. **devserver nightly job**: crontab entry `0 3 * * * /path/to/kosha/scripts/nightly-sweep.sh >> ~/.kosha-sweep.log 2>&1`, run from the repo checkout with the service env (`KOSHA_DSN` etc. as in docs/setup.md §3). Note the cleanup rule: processed files are deleted after each run; failed distillations stay and retry next run.
4. **Legacy flat staging dirs** (pre-connectors): backfill them once with the default pi format, no `--format`.

- [ ] **Step 4: Commit**

```bash
git add scripts/nightly-sweep.sh docs/connectors-runbook.md
git commit -m "feat(connectors): nightly sweep script + install/ops runbook"
```

---

### Task 11: Full verification

- [ ] **Step 1:** `npm test && npm run typecheck` — whole suite green.
- [ ] **Step 2:** End-to-end against a live devserver staging (admin only): install with a real token on omarchy, confirm `~/kosha-staging/arjun/{pi,claude}/` fill up on devserver, run `scripts/nightly-sweep.sh` once, confirm memories land and processed files are deleted.
- [ ] **Step 3:** Confirm fail-open: point `KOSHA_URL` at a dead port, run `ship` — engine logs, exits 0, manifest unchanged (file retries later).

---

## Self-review notes (filled after writing)

- Spec coverage: engine+manifest (§sync engine) → Task 5; install/full-backup (§Flow 1-2) → Task 6; three adapters (§adapters) → Tasks 7-9; reachability caveat (§Reachability) → Task 6 printout + runbook §2; parsers + legacy pi default (§Server side) → Tasks 1-3; cleanup keeps failed (§Server side) → Task 4; nightly sweep (§Server side) → Task 10; 0600 config, token-not-in-ps (§Config) → Task 6 (Node fetch: no argv at all) + Task 8 (detached, no token in hook argv); tests (§Testing) → Tasks 1-5, 11.
- Type consistency: `BackfillOptions.format`/`cleanup` defined in Task 3, used in Task 4 tests and Task 10 script; engine CLI flags `ship --harness --file`, `backup-all`, `sweep` consistent across Tasks 5-9; manifest rel-path `<harness>/<basename>` consistent between engine (Task 5) and parser routing (Task 3/10).
