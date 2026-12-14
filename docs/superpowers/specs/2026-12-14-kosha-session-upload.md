# Kosha session upload — spec

Teammates' machines reach the devserver over tailnet but have no SSH keys; the
rsync runbook does not scale to them. This adds a one-shot upload path that
needs nothing but the browser session they already have.

## Flow

1. Admin adds the user on `/users` (existing).
2. Teammate signs in to the dashboard (Google) and opens **`/setup`**.
3. `/setup` shows the pi MCP commands and, on demand, an **upload token**
   (shown once, stored hashed, revocable).
4. Teammate (or their agent, after `pi mcp login kosha` succeeds) runs:
   ```
   curl -fsSL https://<host>/bootstrap.sh | bash
   ```
   The script packs `~/.pi/agent/sessions` with tar and POSTs it to
   `POST /api/upload-sessions` with `Authorization: Bearer <token>`.
5. The endpoint resolves the entity **from the token**, streams the archive to
   a temp file, extracts it into `~/kosha-staging/<entity>/`, deletes the
   archive, and returns the file count.
6. Backfill stays a separate admin/runbook step on devserver. Upload never
   triggers distillation.

## Security decisions

- **Token, not account sharing.** No SSH, no shared `zosma` password. Tokens
  are per-user, SHA-256 hashed at rest, shown once, revocable. The token is
  the only credential; entity comes from the DB row behind it, never the client.
- **Traversal.** Extraction uses GNU tar, which refuses members containing
  `..` and strips leading `/` (verified). The archive is listed before
  extraction, so a hostile archive is rejected with nothing extracted.
- **Token out of `ps`.** The script passes the bearer header to curl via
  `--config <(…)`, never as a command-line argument.
- Staging dirs are per-entity and already covered by the backfill runbook's
  delete-after-run rule.

## Schema

`upload_tokens` added to `src/schema.sql` (applied by `npm run migrate`):
id, user_id → "user"(id), token_hash (unique), created_at, revoked_at,
last_used_at.

## API

- `GET /api/setup/token` — signed-in user's token metadata (no hashes).
- `POST /api/setup/token` — issue a token; plaintext returned once.
- `DELETE /api/setup/token` — revoke all of the user's tokens.
- `POST /api/upload-sessions` — bearer upload token; tar.gz body; returns
  `{ entity, files }`. 401 on missing/invalid/revoked token, 400 on a bad
  archive.
- `GET /bootstrap.sh` — the script, served by the dashboard host so the
  default `KOSHA_URL` is always the right one.

## Non-goals

- No reference table in v1 (the response's file count suffices; add
  `session_uploads` metadata later if dashboard progress is wanted).
- No auto-backfill trigger; no size cap beyond what streaming allows.
