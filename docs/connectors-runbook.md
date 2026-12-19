---
title: Connectors runbook
nav_order: 7
---

Install, coverage, and ops for the kosha session connectors (pi, claude code,
opencode). Engine: `connectors/sync.mjs`; installer: `connectors/install.sh`.

## Teammate install

1. Get your upload token: ask an admin to run `/setup` on the dashboard, or
   copy an existing token row from `agent_tokens`.
2. From a repo clone, run:

   ```bash
   KOSHA_URL=https://<server>:8791 KOSHA_UPLOAD_TOKEN=<token> bash connectors/install.sh
   ```

   It writes `~/.config/kosha/sync.json` (0600), copies the engine, and asks
   (on a tty) before backing up everything already on disk.
3. Install the per-harness adapters (the installer prints these lines too):

   - **pi:** `pi install <repo>/connectors/pi`
   - **claude code:** `claude plugin marketplace add zosmaai/kosha && claude plugin install kosha-sync`
   - **opencode:** `cp connectors/opencode/kosha-sync.ts ~/.config/opencode/plugin/kosha-sync.ts`

## What the full backup covers

- **pi and claude sessions** are read straight off disk
  (`~/.pi/agent/sessions`, `~/.claude/projects`). The installer asks before
  uploading them; if you decline (or run non-interactively), back up later with
  `node ~/.config/kosha/sync.mjs backup-all`.
- **opencode sessions** live in opencode's db, not plain files: opencode
  history is covered only once the opencode plugin is installed and has run
  (it materializes sessions on the idle event). Since Phase 5 the same plugin
  also captures turns **live** (parity with pi/claude): each idle turn is
  distilled and judge-gated into memory via the engine's `capture --stdin`
  path, detached — session shipping is unchanged.

## Server nightly job

Crontab entry (run from the repo checkout with the service env, `KOSHA_DSN`
etc. as in [docs/setup.md](setup.md) §3):

```
0 3 * * * /path/to/kosha/scripts/nightly-sweep.sh >> ~/.kosha-sweep.log 2>&1
```

The script loops `~/kosha-staging/<entity>/<harness>/` and runs backfill per
entity with the matching `--format` and `--cleanup`. Cleanup rule: files
recorded as processed are deleted after each run; files whose distillation
**failed stay** and retry on the next run.

## Server-side sources (worker)

The `worker` compose service pulls from configured **source instances**
(`sources` table) on an interval (`KOSHA_WORKER_INTERVAL_MS`, default 5 min)
and feeds every item through the same gated path as backfill:
`captureTurns` → validate → remember, with `backfilled_files` sha256 dedupe
and `derives-from`/`related` edges. Migrations stay app-only; the worker
never migrates and never deletes files (cleanup belongs to
nightly-sweep/backfill).

### One-time setup (admin)

1. Google Cloud: create a service account and enable **domain-wide
   delegation** for it, authorizing the four read scopes:
   `https://www.googleapis.com/auth/gmail.readonly`,
   `.../drive.readonly`, `.../chat.spaces.readonly`,
   `.../chat.messages.readonly`.
2. **Grant the service account access to the scoped resources** — delegation
   alone is not access. Share each configured Drive folder/shared drive with
   the service account's email. For Chat, a bare service account is not a
   member of any space: set `chatSubject` in the source config to a user with
   access (the token impersonates that user). Without this, Drive lists
   nothing / returns forbidden and spaces are skipped as "not visible".
3. Store the key encrypted at rest (D0; needs `KOSHA_SECRETS_KEY`):

   ```bash
   npm run sources -- store-key --name google-sa --file sa-key.json
   ```

4. Add a source — scopes are explicit, so nothing ingests without them:

   ```bash
   npm run sources -- add --adapter google --entity someone --secret google-sa --enabled \
     --config '{"mailboxes":[{"email":"someone@corp.com","query":"label:team"}],"folders":[{"id":"1abc"}],"spaces":[{"name":"spaces/AAAA"}]}'
   ```

   Per-mailbox `entity` overrides the source entity for that mailbox's items.
5. `npm run sources -- list` shows configured sources and last errors;
   `enable`/`disable` toggle (disabling is the delete — config rows are never
   hard-deleted). Cursors are per-row state, not listed.
6. Upgrading an existing database: run `npm run migrate` once — the additive
   `sources` table is applied by the app, never by the worker.

### First-run semantics

- **Gmail:** a mailbox with a `query` runs that query once; without one, only
  mail arriving after enablement ingests (no whole-mailbox firehose).
- **Drive folders / Docs:** current folder contents ingest (a doc counts iff
  it lives in a configured folder); `modifiedTime` cursor afterwards. A
  shared-drive root can be supplied as a folder `id`.
- **Chat spaces:** all messages in the named space ingest once; message-time
  cursor afterwards.
- Per tick, each list call is capped (5 pages × 100). Gmail lists
  **newest-first**, so a capped tick stores the exact query + continuation
  page token and the next tick resumes the drain with them (a date watermark
  alone would re-fetch the newest page forever); Drive lists oldest-first,
  so a capped tick drains naturally on the next tick. A page whose items
  fail holds the cursor so that page re-lists next tick (deduped by packet
  sha), instead of silently skipping older mail behind a newer cursor.

### Ops

- An item-level failure (fetch, validation outage, remember) holds the whole
  source cursor for retry (`last_error` says so); re-listing is safe because
  processed items are sha-skipped. Inside `collect`, per-mailbox list/fetch
  failures and per-space message failures are isolated (e.g. a Chat 403 on one
  mailbox): healthy scopes still ingest and persist their cursors while only
  the failing scope's cursor holds (`last_error` still notes the failure).
  Section-level calls (Gmail/Chat token exchange, Chat `spaces.list`) still
  fail the whole section.
- The web sources API (POST/PATCH) is gated by `KOSHA_ADMIN_EMAILS`
  (comma-separated, case-insensitive; set it in the same `.env` as
  `KOSHA_DB_PASSWORD` — compose forwards it to the app service): sources config
  grants DWD impersonation over arbitrary mailboxes. Unset = any signed-in user
  (single-box default); the CLI `sources` command is the local-admin fallback
  either way.
- Worker service in `docker-compose.yml` (`npm run worker`): no port, no
  `/data` volume, never migrates.
- `sessions` adapter sources drain the nightly staging dir
  (`KOSHA_STAGING_DIR`) on the same loop; overlap with nightly-sweep is safe
  (sha dedupe), and the worker never deletes files.

## Legacy flat staging dirs (pre-connectors)

Staging dirs from before the connectors have no `<entity>/<harness>/` layout.
Backfill them once with the default pi format — no `--format` flag:

```bash
npm run backfill -- --entity <name> --sessions '<glob>' --cleanup
```