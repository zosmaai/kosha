# Kosha connectors — spec

Team members run different harnesses: some use pi only, some Claude Code only
(e.g. Pranay), some all three. Kosha memory today is mined only from pi
sessions. This design adds native connectors for all three harnesses so every
session, from every machine, feeds the same distillation pipeline — and so
installing any one connector backfills everything reachable on that machine
at once.

Builds on the shipped pi upload path (spec
`2026-12-14-kosha-session-upload.md`: upload tokens, `/setup`,
`POST /api/upload-sessions`, `~/kosha-staging/<entity>/`, backfill with
`backfilled_files` hash tracking).

## Flow

1. An install step writes `~/.config/kosha/sync.json` (`{ koshaUrl, token }`,
   mode 0600; token prompted once, from `/setup`, or read from
   `KOSHA_UPLOAD_TOKEN`). The same install step kicks off the **one-time full
   backup**, detached with a timeout — never inside a harness hook.
2. **Full backup**: the sync engine scans every harness store it can reach
   from its install context and uploads all existing sessions. See
   "Reachability" below for what each context covers.
3. Steady state: each connector's harness hook uploads that session when it
   ends; a throttled sweep (at most once per day, shared across harnesses via
   the single manifest) catches anything the hooks missed. Sweeps and full
   backups always run detached with a timeout.
4. Server extracts into `~/kosha-staging/<entity>/<harness>/`. Backfill
   distills on its own schedule (nightly sweep) and then cleans up processed
   files (see "Server side"). Upload never triggers distillation.

## Reachability (what "backs up everything" means)

- The **pi and claude connectors** read session stores directly off disk
  (`~/.pi/agent/sessions`, `~/.claude/projects`), so whichever is installed
  first fully backs up pi + claude sessions on that machine.
- **opencode sessions are not plain files** (db/JSON storage, and the API is
  only reachable from inside a running opencode). Only the **opencode
  connector** materializes them; installing pi or claude first does not
  back up opencode history. The opencode connector's install/full-backup
  covers opencode, and its engine also scans pi + claude stores, so once all
  three are installed everything on the machine is covered.

## The sync engine (one package, `kosha/connectors/`)

Language: **dependency-free Node (ESM)**, one engine module
(`connectors/sync.mjs`) plus per-harness adapter files. It uses `node:crypto`
for the manifest and the system `tar`/`curl` binaries (same tools the server
endpoint already relies on), so every adapter can bundle the single engine
file without a build or publish step.

- **Scan**: pi + claude stores off disk; opencode storage via the opencode
  plugin API when running inside opencode (see Reachability).
- **Materialized opencode export**: the opencode adapter writes
  `~/.local/state/kosha/opencode-export/<session-id>.jsonl` with lines
  `{role, text, ts}`. Naming is stable per session, and `ts` comes from
  stored message data, so re-exports of an unchanged session are
  byte-identical (stable sha → idempotent).
- **Manifest**: `~/.config/kosha/sync-state.json` — per-file sha256. Upload
  only new/changed files; writes are atomic (temp file + rename) so concurrent
  harnesses cannot double-upload. Known limit: a resumed/growing session gets
  a new sha and is re-uploaded and re-distilled whole; `remember` dedupe
  absorbs the overlap at the cost of LLM time.
- **Upload**: tar.gz with member paths prefixed `pi/`, `claude/`, `opencode/`
  → `POST /api/upload-sessions` with `Authorization: Bearer <token>`. Token is
  passed via curl `--config <(…)`, never a command-line argument.
- **Fail-open**: every engine error is logged, never blocks the harness.

## The three adapters (thin, engine-only)

- **pi** — `pi-kosha-sync` extension package (alongside the other `pi-*`
  packages): session-end lifecycle hook uploads that session; install runs the
  full backup.
- **claude code** — plugin bundling the engine script; its `SessionEnd` hook
  runs `sync.mjs ship <transcript_path>` (the hook receives `session_id` and
  `transcript_path` on stdin). The transcript JSONL is shipped as-is.
- **opencode** — plugin file bundling the engine; on the session idle/end
  event it materializes the session via the opencode API and ships the export.

Each adapter also runs the throttled sweep on harness start.

## Server side

- **Staging layout**: `~/kosha-staging/<entity>/<harness>/…`. Connectors
  prefix tar members; the endpoint extracts as today (GNU tar refuses `..`
  members, strips leading `/`, listing before extraction).
- **Parsers** in `src/session.ts`: `parseClaudeText` (claude JSONL:
  `type: user/assistant` entries; text blocks only, like the existing
  `textOf` — `tool_result`, `isMeta`, and sidechain entries are skipped) and
  `parseOpencodeText` (`{role,text,ts}` lines). Both return the existing
  `SessionDoc`; the chunk/distill/remember path is untouched. Legacy flat
  uploads (pre-connectors) are parsed with the pi parser by default — only pi
  uploads were possible before.
- **Nightly sweep + cleanup** (new code in `scripts/backfill.ts`, not just a
  runbook change): the job loops over entity directories under
  `~/kosha-staging`, runs backfill per entity, then **unlinks each file
  recorded as processed** (inserted / duplicate / superseded / skipped).
  Files whose distillation **failed stay** for the next run's retry.
  Per-file unlink (never `rm -rf` of an entity dir) so a concurrent upload
  extracting into the same tree is untouched; a file re-uploaded mid-run is
  re-processed at worst, and `backfilled_files` prevents double distillation.
  This replaces the runbook's manual delete-after-run rule.

## Config, security, identity

Unchanged model from the upload spec: the token is the only credential; the
entity comes from the DB row behind it, never the client; tokens are per-user,
SHA-256 hashed at rest, shown once, revocable; the token never appears in
`ps`. `~/.config/kosha/sync.json` is written mode 0600.

## Testing

- Parser unit tests: claude + opencode format fixtures, no DB (mirrors
  existing `src/session.test.ts` style).
- Cleanup: backfill deletes processed files and keeps failed ones (fixture
  test, no DB where possible).
- Sync engine: manifest idempotence, atomic write, and tar-prefixing tested
  against a local mock endpoint; adapters tested in dry-run mode.

## Non-goals

- Per-turn streaming (future; no flag in v1).
- Auto-distill trigger from upload.
- Size caps beyond what streaming allows.
- Dashboard progress view / reference table.
- rsync/SSH path (kept as the admin fallback only).
- Backing up opencode history from a non-opencode connector.
