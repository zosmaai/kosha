# Connect docs + setup page design

Date: 2026-12-15 · Branch: `feat/connect-docs` (worktree `../kosha-connect-docs`)
Source: handoff for deferred review item S10 + user requests in session.

## Goal

Document the connector env vars and backfill flags, replace the legacy session-upload
path with the connector flow on the /setup page (harness tabs, connector recommended),
and make the mobile nav a collapsible side drawer.

## Decisions (user-approved)

1. **Legacy removed, not kept alongside.** The pi-only `bootstrap.sh` one-liner is
   deleted: `web/src/app/bootstrap.sh/route.ts` and `web/src/lib/bootstrap-script.ts`.
   The upload endpoint `/api/upload-sessions` stays (the connector engine posts to the
   same endpoint), and the nightly sweep's legacy-flat-dir handling stays (existing
   server data still needs it). Historical spec/plan docs are untouched.
2. **Panel after token creation:** one recommended block —
   `KOSHA_UPLOAD_TOKEN=<token> bash connectors/install.sh` (from a repo clone) — then
   `@ui-sdk/react/tabs` (pi / claude code / opencode), each tab a command `<pre>`
   mirroring `docs/connectors-runbook.md` §1. Token already visible on screen.
3. **Command text is a pure function** (`web/src/lib/connect-commands.ts`) so it is
   testable in the existing node-env vitest setup (no DOM deps added; the panel and
   drawer themselves stay untested — noted in the PR).
4. **Mobile nav:** the header nav strip in `shell.tsx` is replaced by a slim header
   (Brand + menu button) opening an `@ui-sdk/react/drawer` (`side="start"`, controlled
   `open`/`onOpenChange`, closes on link click) containing the same nav list and user
   block as the desktop aside. Desktop unchanged. `@ui-sdk/react` is this project's
   shadcn-style library (components.json style `ui-sdk-nova`); primitives are
   unstyled, so Tailwind classes match existing panel/sidebar styling.
5. **Docs:** `docs/setup.md` gains a "Session connectors" section (install lines,
   env vars, backfill flags); `CONTEXT.md` gains a Connectors section and the flags in
   Backfill.

## Facts to document (from code, not assumed)

- Client (installer/engine): `KOSHA_URL` (installer default
  `https://devserver.tail3ff43a.ts.net:8791`, persisted to `~/.config/kosha/sync.json`
  as `koshaUrl`), `KOSHA_UPLOAD_TOKEN`, engine test hooks `KOSHA_SYNC_HOME` (state
  root, defaults to homedir), `KOSHA_SYNC_DRY_RUN`, `KOSHA_SYNC_DUMP`.
- Server: `KOSHA_STAGING_DIR` (nightly-sweep root, defaults `~/kosha-staging`).
- Backfill: `--format pi|claude|opencode` (default `pi`), `--cleanup` (unlink files
  recorded as processed; failed distillations stay and retry next run).

## Out of scope

Handoff deferred items: fetch-vs-curl memory limit, manifest locking, claude plugin
bundling the engine, pi adapter shipping its own session, speculative-generality
cleanups. No new npm dependencies.

## Gates

`npm test` (root + web), `npm run typecheck`, web `next build` green. PR off `main`.
