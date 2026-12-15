---
title: Connectors runbook
nav_order: 7
---

Install, coverage, and ops for the kosha session connectors (pi, claude code,
opencode). Engine: `connectors/sync.mjs`; installer: `connectors/install.sh`.

## Teammate install

1. Get your upload token: ask an admin to run `/setup` on the dashboard, or
   copy an existing token row from `upload_tokens`.
2. From a repo clone, run:

   ```bash
   bash connectors/install.sh
   ```

   It writes `~/.config/kosha/sync.json` (0600), copies the engine, and kicks
   a detached full backup of everything already on disk.
3. Install the per-harness adapters (the installer prints these lines too):

   - **pi:** `pi install <repo>/connectors/pi`
   - **claude code:** `claude plugin marketplace add zosmaai/kosha && claude plugin install kosha-sync`
   - **opencode:** `cp connectors/opencode/kosha-sync.ts ~/.config/opencode/plugin/kosha-sync.ts`

## What the full backup covers

- **pi and claude sessions** are read straight off disk
  (`~/.pi/agent/sessions`, `~/.claude/projects`), so the first install backs
  up all existing pi + claude sessions on that machine.
- **opencode sessions** live in opencode's db, not plain files: opencode
  history is covered only once the opencode plugin is installed and has run
  (it materializes sessions on the idle/end event).

## devserver nightly job

Crontab entry (run from the repo checkout with the service env, `KOSHA_DSN`
etc. as in [docs/setup.md](setup.md) §3):

```
0 3 * * * /path/to/kosha/scripts/nightly-sweep.sh >> ~/.kosha-sweep.log 2>&1
```

The script loops `~/kosha-staging/<entity>/<harness>/` and runs backfill per
entity with the matching `--format` and `--cleanup`. Cleanup rule: files
recorded as processed are deleted after each run; files whose distillation
**failed stay** and retry on the next run.

## Legacy flat staging dirs (pre-connectors)

Staging dirs from before the connectors have no `<entity>/<harness>/` layout.
Backfill them once with the default pi format — no `--format` flag:

```bash
npm run backfill -- --entity <name> --sessions '<glob>' --cleanup
```