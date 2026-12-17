---
title: Adam feedback — docs, docker onboarding, connector consent
date: 2026-12-16
status: approved
---

# kosha: respond to external feedback (Adam @trigger.tools)

## Background

Adam (adam@trigger.tools, X @adamdotenv) found kosha via a Reddit post and sent
five points about docs/onboarding (email 2026-12-16, "kosha quick feedback").
Every claim was verified against the repo before scoping:

1. **Docker onboarding** — compose exists but there is no `.env.example`;
   `KOSHA_ENDPOINT`/model ids default to empty in compose, so the server boots
   and the first `remember` fails at runtime. The Dockerfile's `npm ci` works
   (root lockfile is in sync; web deps are in it via workspaces — verified with
   `npm ci --dry-run`). The "committed lockfile is stale — use `npm install`,
   not `npm ci`" notes in `docs/server.md` §3 and `web/README.deploy.md` §1 are
   stale leftovers from before the lock refresh.
2. **server.md buries compose** — confirmed: a 6-step manual systemd/tailscale
   setup with a 14-key env file; compose is never mentioned.
3. **Connector backup uploads everything** — confirmed: `connectors/install.sh`
   fires a detached `backup-all` immediately (every existing pi + claude
   `.jsonl`), no count, no prompt. No new-sessions-only mode exists in sync.mjs.
4. **No cross-agent recall demo** — confirmed: README shows the graph gif and
   screenshots; nothing shows agent A saving a fact that agent B recalls.
5. **Internal machine names leak into public docs** — confirmed: devserver,
   cachyos, zosma.ai appear in `docs/setup.md`, `docs/users.md`, README,
   `docs/connectors-runbook.md`; `install.sh` defaults `KOSHA_URL` to
   `https://devserver:8791`.

## Decisions

- Backup consent (point 3): **count + ask** — the installer counts existing
  session files and prompts on a tty; non-interactive runs skip the full backup
  and print the manual command. (User chose this 2026-12-16.)
- Work happens in git worktree `../kosha-adam-feedback` on branch
  `fix/adam-feedback` (standing rule: fresh ticket = fresh worktree).
- Reply to Adam is drafted after testing and deploy, presented in chat; the
  user sends it manually. (User request 2026-12-16.)

## Changes

### 1. Docker onboarding

- New `.env.example` at repo root: every compose variable
  (`KOSHA_ENDPOINT`, `KOSHA_LLM_MODEL`, `KOSHA_EMBEDDING_MODEL`,
  `KOSHA_EMBEDDING_DIM`, `KOSHA_PORT`, `KOSHA_DB_PASSWORD`,
  `KOSHA_ALLOWED_DOMAINS`) with a one-line comment each; note that
  endpoint + model ids are required for embeddings/LLM.
- README "Run the server (one command)": one-line pointer to `.env.example`
  before `docker compose up`.
- Remove the stale lockfile claim from `docs/server.md` §3 and
  `web/README.deploy.md` §1 (keep the env-export-around-build note).
- No boot-time fail-fast on missing endpoint: the runtime error already names
  the missing vars, and `.env.example` fixes discoverability.

### 2. server.md restructure

- New top section "## Docker compose (default)": clone, `docker compose up
  -d`, env pointer, port override note.
- Existing 6 steps moved under "## Manual setup (advanced)", content unchanged.

### 3. install.sh consent + required KOSHA_URL

- Count existing pi (`~/.pi/agent/sessions`) + claude (`~/.claude/projects`)
  `.jsonl` files; print count and approximate total size.
- tty and count > 0: prompt `Upload N existing session files? [y/N]`.
  yes → detached `backup-all` as today. no → skip and print the manual command.
- No tty (or count = 0): skip the full backup; print
  `node ~/.config/kosha/sync.mjs backup-all` as the manual option.
- `KOSHA_URL` becomes required:
  `KOSHA_URL="${KOSHA_URL:?set KOSHA_URL=https://<server>:8791 — see docs/install.md}"`.
  The `https://devserver:8791` default is removed. Update the examples in
  `docs/connectors-runbook.md` and `docs/install.md` to pass `KOSHA_URL`.
- Test in `tests/connectors.test.ts`: run install.sh in a temp HOME with fake
  session files and `KOSHA_UPLOAD_TOKEN` set; assert sync.json is written with
  mode 0600, and that a non-tty stdin skips the backup (no upload state
  created, config still written).

### 4. README transcript

- Short "Example session" block after the tagline, before the Demo gif: a
  Claude Code session saves a fact via `mcp__kosha__remember`, then a pi
  session in another project recalls it via `mcp__kosha__recall`. Labeled
  illustrative; real tool names; ≤ 15 lines.

### 5. Genericize internal names

- `docs/setup.md`: devserver → `<your-host>`, `zosma@` → `<user>@`, cachyos →
  `<gpu-host>`; "Admin (devserver only)" → "Admin (server host)".
- `docs/users.md`: `someone@zosma.ai` → `someone@your-company.com`.
- README: drop/generalize "It runs on devserver" (internal deployment facts
  belong in CONTEXT.md, which already holds them); add-user example email →
  placeholder.
- `docs/connectors-runbook.md`: "devserver nightly job" → "Server nightly
  job".
- `web/README.deploy.md`: genericize concrete internal refs (devserver host,
  `zosma` user, `https://devserver:8791` ×2) with the same placeholders;
  historical step references stay.
- CONTEXT.md and AGENTS.md unchanged — internal by design.

## Testing

- `npm test` and `npm run typecheck` in the worktree (includes the new
  installer test).
- Manual check of both install.sh prompt paths (y and n) in a temp HOME with
  fake session files.
- `docker build` smoke test if Docker is available on this machine (Adam
  could not run it; verify the `npm ci` + build path end to end).

## Deploy and reply

- Commit on `fix/adam-feedback`, push, PR to main, merge.
- "Deploy" for this change is the docs site: GitHub Pages builds from `/docs`
  on main. No app/service redeploy — nothing runtime-facing changes. Verify
  the Pages site renders after merge.
- Then draft the reply to Adam: what was fixed per point, thanks, and what was
  deliberately not done and why. Present it in chat; the user sends it.

## Out of scope

- New sync.mjs modes (new-sessions-only backup).
- Boot-time endpoint validation.
- M8ven listing actions.
- Sending the Adam reply automatically.