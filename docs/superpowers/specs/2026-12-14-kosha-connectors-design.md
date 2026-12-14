# Kosha connectors — spec

Team members run different harnesses: some use pi only, some Claude Code only
(e.g. Pranay), some all three. Kosha memory today is mined only from pi
sessions. This design adds native connectors for all three harnesses so every
session, from every machine, feeds the same distillation pipeline — and so
installing any one connector backfills everything on that machine at once.

Builds on the shipped pi upload path (spec
`2026-12-14-kosha-session-upload.md`: upload tokens, `/setup`,
`POST /api/upload-sessions`, `~/kosha-staging/<entity>/`, backfill with
`backfilled_files` hash tracking).

## Flow

1. Install a connector for any harness; it asks for the user's upload token
   once (from `/setup`) and saves it to `~/.config/kosha/sync.json`.
2. **Immediately after auth, a one-time full backup runs**: the sync engine
   scans every harness store present on the machine and uploads all existing
   sessions. Whichever connector is installed first does it; the others find
   the manifest current and skip.
3. Steady state: each connector's harness hook uploads that session when it
   ends; a periodic sweep catches anything the hooks missed.
4. Server extracts into `~/kosha-staging/<entity>/<harness>/`. Backfill
   distills on its own schedule (nightly sweep); upload never triggers
   distillation.

## The sync engine (one package, `kosha/connectors/`)

- **Scan**: `~/.pi/agent/sessions/**/*.jsonl`, `~/.claude/projects/*/*.jsonl`,
  and opencode storage via the opencode API (sessions live in its db/JSON
  storage, not shippable files).
- **Manifest**: `~/.config/kosha/sync-state.json` — per-file sha256. Upload
  only new/changed files; re-running is idempotent and never re-uploads.
- **Upload**: tar.gz with member paths prefixed `pi/`, `claude/`, `opencode/`
  → `POST /api/upload-sessions` with `Authorization: Bearer <token>`. Token is
  passed via curl `--config <(…)`, never a command-line argument.
- **Fail-open**: every engine error is logged, never blocks the harness.
- **Deferred**: `KOSHA_SYNC_MODE=turn` (per-turn streaming) is a flag only in
  v1; session-end is the backbone.

## The three adapters (thin, engine-only)

- **pi** — `pi-kosha-sync` extension package (alongside the other `pi-*`
  packages): session-end lifecycle hook uploads that session; install runs the
  full backup.
- **claude code** — plugin whose `SessionEnd` hook runs the shipper. The hook
  receives `session_id` and `transcript_path` on stdin; the transcript JSONL
  is shipped as-is.
- **opencode** — plugin on the session idle/end event: materializes the
  session via the opencode API as JSONL lines `{role, text, ts}` and ships
  that file.

Plus a sweep at connector install and on each harness start (throttled to at
most once per day), so a session created without its hook (e.g. a bare CLI
run) is still collected.

## Server side

- **Staging layout**: `~/kosha-staging/<entity>/<harness>/…`. Connectors
  prefix tar members; the endpoint extracts as today (GNU tar refuses `..`
  members, strips leading `/`, listing before extraction).
- **Parsers** in `src/session.ts`: `parseClaudeText` (claude JSONL:
  `type: user/assistant` entries, content blocks) and `parseOpencodeText`
  (`{role,text,ts}` lines). Both return the existing `SessionDoc`; the
  chunk/distill/remember path is untouched. Backfill picks the parser by the
  `<harness>` staging directory name, falling back to sniffing the first JSONL
  line for legacy flat uploads.
- **Sweep**: systemd timer/cron on devserver runs backfill over
  `~/kosha-staging` nightly. `backfilled_files` hash tracking makes unchanged
  files a no-op, so client manifest + server tracking mean a re-uploaded file
  is never distilled twice. Runbook addition, not new code.

## Config, security, identity

Unchanged model from the upload spec: the token is the only credential; the
entity comes from the DB row behind it, never the client; tokens are per-user,
SHA-256 hashed at rest, shown once, revocable; the token never appears in
`ps`. `~/.config/kosha/sync.json` holds `{ koshaUrl, token }`, written by the
installer (token prompted once from `/setup`).

## Testing

- Parser unit tests: claude + opencode format fixtures, no DB (mirrors
  existing `src/session.test.ts` style).
- Sync engine: manifest idempotence and tar-prefixing tested against a local
  mock endpoint; adapters tested in dry-run mode.

## Non-goals

- Per-turn streaming (flag only).
- Auto-distill trigger from upload.
- Size caps beyond what streaming allows.
- Dashboard progress view / reference table.
- rsync/SSH path (kept as the admin fallback only).
