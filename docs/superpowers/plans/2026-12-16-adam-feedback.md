# Adam Feedback Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Address all five points of Adam's external feedback on kosha: docker onboarding, compose-first server docs, connector-backup consent, a cross-agent recall transcript, and genericized public docs — then deploy and draft Adam's reply.

**Architecture:** Docs-and-installer changes only; no app runtime code changes. One behavior change: `connectors/install.sh` stops auto-uploading old sessions and asks first (count + confirm on tty; skip when non-interactive), and `KOSHA_URL` becomes required instead of defaulting to an internal hostname.

**Tech Stack:** Bash (installer), vitest (tests), Docker/compose, GitHub Pages (docs site from `/docs`).

**Roadmap:** None

**Phase:** Single-plan implementation

**Spec:** `docs/superpowers/specs/2026-12-16-adam-feedback-design.md`

**Worktree:** `/home/arjun/code/pi-packages/kosha-adam-feedback` on branch `fix/adam-feedback`. All paths below are relative to the worktree root.

---

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `.env.example` | Create | Compose variable template with comments |
| `connectors/install.sh` | Modify | Consent-gated backup; required `KOSHA_URL` |
| `tests/connectors.test.ts` | Modify | Two new installer tests |
| `README.md` | Modify | Env pointer, transcript block, genericize names |
| `docs/server.md` | Modify | Compose-first restructure; drop stale lockfile claim |
| `web/README.deploy.md` | Modify | Drop stale lockfile claim |
| `docs/setup.md` | Modify | Genericize names; installer examples |
| `docs/users.md` | Modify | Placeholder email |
| `docs/connectors-runbook.md` | Modify | Genericize heading; consent wording |

---

### Task 1: Docker onboarding — `.env.example`, README pointer, stale lockfile claims

**Files:**
- Create: `.env.example`
- Modify: `README.md` ("Run the server (one command)" section)
- Modify: `docs/server.md` (§3 Build)
- Modify: `web/README.deploy.md` (§1 Build)

- [ ] **Step 1: Create `.env.example`**

```text
# kosha docker compose environment. Copy to .env and fill in before
# `docker compose up`. KOSHA_ENDPOINT + model ids are required for
# embeddings/LLM: without them the server boots but memory writes fail.

# OpenAI-compatible endpoint for embeddings + LLM judge (e.g. llama-swap).
KOSHA_ENDPOINT=http://<gpu-host>:8001/v1
# Real model ids from <endpoint>/v1/models — never assumed.
KOSHA_LLM_MODEL=
KOSHA_EMBEDDING_MODEL=
# Embedding vector length. Probe it: POST /v1/embeddings with the model,
# take the length of one vector. Baked into the schema at first write.
KOSHA_EMBEDDING_DIM=768

# Host port kosha web listens on.
KOSHA_PORT=8791
# Postgres password inside compose (compose default: brain).
KOSHA_DB_PASSWORD=
# Comma-separated Google domains allowed to sign in.
KOSHA_ALLOWED_DOMAINS=
```

- [ ] **Step 2: README — point at `.env.example`**

In `README.md`, in the "Run the server (one command)" section, replace:

```
Kosha serves on `:8791` (override with `KOSHA_PORT`). Put the host on your tailnet
for private access; set `KOSHA_ENDPOINT` plus real model ids for embeddings/LLM
(see [docs/server.md](docs/server.md)).
```

with:

```
Before the first memory write, set `KOSHA_ENDPOINT` plus real model ids in `.env`
(`cp .env.example .env`) — the server boots without them, but embeddings/LLM
calls fail at runtime (see [docs/server.md](docs/server.md)). Kosha serves on
`:8791` (override with `KOSHA_PORT`); put the host on your tailnet for private
access.
```

- [ ] **Step 3: `docs/server.md` — drop the stale lockfile claim**

In §3 Build, replace:

```
env loaded). The committed lockfile is stale — use `npm install`, not `npm ci`.
Export the env **around the build**:
```

with:

```
env loaded). The committed lockfile is in sync — `npm ci` works. Export the env
**around the build**:
```

- [ ] **Step 4: `web/README.deploy.md` — drop the stale lockfile claim**

In §1 Build, replace:

```
The committed `package-lock.json` is stale relative to `package.json` (deps were
added after task 2 without a lock refresh), so `npm ci` fails on a clean
checkout; use `npm install` until the lock is regenerated. Do step 2 first and
```

with:

```
The committed lockfile is in sync — `npm ci` works on a clean checkout. Do
step 2 first and
```

- [ ] **Step 5: Verify + commit**

Run: `grep -rn "lockfile is stale\|npm ci\` fails" README.md docs/ web/README.deploy.md`
Expected: no matches.

```bash
git add .env.example README.md docs/server.md web/README.deploy.md
git commit -m "docs: .env.example, compose env pointer, fix stale lockfile claims"
```

---

### Task 2: server.md — compose-first restructure

**Files:**
- Modify: `docs/server.md`

- [ ] **Step 1: Insert compose section, demote manual steps**

In `docs/server.md`, replace:

```
One Postgres with pgvector, one Next.js app, one service. Nothing else.

## 1. Database
```

with:

```
One Postgres with pgvector, one Next.js app, one service. Nothing else.

## Docker compose (default)

From a clone of this repo:

```bash
cp .env.example .env   # fill in KOSHA_ENDPOINT + model ids, then:
docker compose up -d
```

Serves on `:8791` (override `KOSHA_PORT` in `.env`). Postgres+pgvector and the
app are both containers; the schema migration runs on boot. Everything below is
the manual, self-managed alternative — same result, more control.

## Manual setup (advanced)

### 1. Database
```

Then renumber the remaining manual-section headings in the same file:
`## 2. Environment file` → `### 2. Environment file`, `## 3. Build` →
`### 3. Build`, `## 4. Service` → `### 4. Service`, `## 5. Publish on the
tailnet` → `### 5. Publish on the tailnet`, `## 6. Verify` → `### 6. Verify`.
(The intro of each section is unchanged.)

- [ ] **Step 2: Verify + commit**

Run: `grep -n "^## \|^### " docs/server.md`
Expected: `## Docker compose (default)`, `## Manual setup (advanced)`, then
`### 1.` through `### 6.` in order.

```bash
git add docs/server.md
git commit -m "docs(server): compose as default path, manual setup demoted"
```

---

### Task 3: install.sh — consent-gated backup + required KOSHA_URL (TDD)

**Files:**
- Modify: `tests/connectors.test.ts`
- Modify: `connectors/install.sh`
- Modify: `docs/connectors-runbook.md` (teammate install step 2 + "What the full backup covers")
- Modify: `docs/setup.md` (§4 step 2 + `KOSHA_URL` env-table row)

Note: `docs/install.md`'s examples already pass `KOSHA_URL` explicitly — no change needed there.

- [ ] **Step 1: Write the failing tests**

In `tests/connectors.test.ts`: add `statSync` to the `node:fs` import:

```ts
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
```

Append at the end of the file:

```ts
describe("connectors/install.sh", () => {
  const INSTALLER = join(fileURLToPath(new URL(".", import.meta.url)), "..", "connectors", "install.sh");

  function installHome(): string {
    const home = mkdtempSync(join(tmpdir(), "kosha-install-"));
    mkdirSync(join(home, ".pi", "agent", "sessions"), { recursive: true });
    writeFileSync(join(home, ".pi", "agent", "sessions", "s1.jsonl"), "x\n");
    return home;
  }

  it("writes config 0600 and skips the full backup when stdin is not a tty", () => {
    const home = installHome();
    const res = spawnSync("bash", [INSTALLER], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, KOSHA_URL: "http://x.invalid", KOSHA_UPLOAD_TOKEN: "t" },
    });
    expect(res.status).toBe(0);
    const cfg = join(home, ".config", "kosha", "sync.json");
    expect(existsSync(cfg)).toBe(true);
    expect(statSync(cfg).mode & 0o777).toBe(0o600);
    expect(res.stdout).toContain("NOT uploaded");
    expect(existsSync(join(home, ".config", "kosha", "sync-state.json"))).toBe(false);
  });

  it("fails with a clear message when KOSHA_URL is unset", () => {
    const home = installHome();
    const res = spawnSync("bash", [INSTALLER], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, KOSHA_UPLOAD_TOKEN: "t", KOSHA_URL: undefined },
    });
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("KOSHA_URL");
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/connectors.test.ts`
Expected: 2 failures — first test fails because the current installer uploads
immediately (no "NOT uploaded" in stdout, and it may create sync-state.json via
the detached backup); second fails because the current installer has a
`KOSHA_URL` default and exits 0.

- [ ] **Step 3: Rewrite `connectors/install.sh`**

Replace the whole file with:

```bash
#!/usr/bin/env bash
# kosha connectors installer: writes config + engine. Existing pi/claude
# sessions are uploaded only after an explicit yes on a tty; otherwise the
# manual backup command is printed. Detached — never blocks.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KOSHA_URL="${KOSHA_URL:?set KOSHA_URL=https://<server>:8791 — see docs/install.md}"
TOKEN="${KOSHA_UPLOAD_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -t 0 ]; then read -rsp "kosha upload token: " TOKEN; echo; fi
[ -n "$TOKEN" ] || { echo "set KOSHA_UPLOAD_TOKEN or run on a tty" >&2; exit 1; }

# JSON-escape backslash and quote so token/URL can't break the config file.
json_escape() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

mkdir -p "$HOME/.config/kosha"
umask 077
printf '{\n  "koshaUrl": "%s",\n  "token": "%s"\n}\n' "$(json_escape "$KOSHA_URL")" "$(json_escape "$TOKEN")" > "$HOME/.config/kosha/sync.json"
# umask only guards creation; an existing file keeps its mode — force 0600.
chmod 600 "$HOME/.config/kosha/sync.json"
umask 022
cp "$HERE/sync.mjs" "$HOME/.config/kosha/sync.mjs"
# The opencode step printed below copies into this dir; create it so a fresh
# machine's cp can't fail with "No such file or directory".
mkdir -p "$HOME/.config/opencode/plugin"

# Existing-session backup is opt-in: count pi + claude transcripts (same roots
# the engine's backup-all scans), ask on a tty, skip on non-interactive runs.
count=$(find "$HOME/.pi/agent/sessions" "$HOME/.claude/projects" -type f -name '*.jsonl' 2>/dev/null | wc -l || true)
bytes=$(find "$HOME/.pi/agent/sessions" "$HOME/.claude/projects" -type f -name '*.jsonl' -print0 2>/dev/null | xargs -0 -r du -cb 2>/dev/null | tail -1 | cut -f1 || true)
bytes=${bytes:-0}
upload_all=0
if [ "$count" -gt 0 ] && [ -t 0 ]; then
  printf 'kosha: %d existing session file(s), ~%s. Upload them now? [y/N] ' "$count" "$(numfmt --to=iec "$bytes" 2>/dev/null || echo "${bytes}B")"
  read -r reply || true
  case "$reply" in [yY]*) upload_all=1 ;; esac
fi

if [ "$upload_all" = 1 ]; then
  ( node "$HOME/.config/kosha/sync.mjs" backup-all >/dev/null 2>&1 & ) &
  echo "installed. Full backup running in the background."
else
  echo "installed. Existing sessions were NOT uploaded."
  echo "To back them up later: node $HOME/.config/kosha/sync.mjs backup-all"
fi
echo "Next steps per harness:"
echo "  pi:       pi install $HERE/pi"
echo "  claude:   claude plugin marketplace add zosmaai/kosha && claude plugin install kosha-sync"
echo "  opencode: cp $HERE/opencode/kosha-sync.ts ~/.config/opencode/plugin/kosha-sync.ts"
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/connectors.test.ts`
Expected: all pass (existing engine tests + 2 new installer tests).

- [ ] **Step 5: Update the docs examples**

`docs/connectors-runbook.md` — in "Teammate install" step 2, replace:

```
   ```bash
   bash connectors/install.sh
   ```

   It writes `~/.config/kosha/sync.json` (0600), copies the engine, and kicks
   a detached full backup of everything already on disk.
```

with:

```
   ```bash
   KOSHA_URL=https://<server>:8791 KOSHA_UPLOAD_TOKEN=<token> bash connectors/install.sh
   ```

   It writes `~/.config/kosha/sync.json` (0600), copies the engine, and asks
   (on a tty) before backing up everything already on disk.
```

`docs/connectors-runbook.md` — in "What the full backup covers", replace:

```
- **pi and claude sessions** are read straight off disk
  (`~/.pi/agent/sessions`, `~/.claude/projects`), so the first install backs
  up all existing pi + claude sessions on that machine.
```

with:

```
- **pi and claude sessions** are read straight off disk
  (`~/.pi/agent/sessions`, `~/.claude/projects`). The installer asks before
  uploading them; if you decline (or run non-interactively), back up later with
  `node ~/.config/kosha/sync.mjs backup-all`.
```

`docs/setup.md` — in §4 step 2, replace:

```
   ```bash
   bash connectors/install.sh
   ```

   It writes `~/.config/kosha/sync.json` (0600), copies the engine, and kicks a
   detached full backup of everything already on disk.
```

with:

```
   ```bash
   KOSHA_URL=https://<server>:8791 KOSHA_UPLOAD_TOKEN=<token> bash connectors/install.sh
   ```

   It writes `~/.config/kosha/sync.json` (0600), copies the engine, and asks
   (on a tty) before backing up everything already on disk.
```

`docs/setup.md` — in the env-var table, replace the `KOSHA_URL` row:

```
| `KOSHA_URL` | client | Server base URL. Installer default `https://devserver:8791`; persisted as `koshaUrl` in `~/.config/kosha/sync.json`. |
```

with:

```
| `KOSHA_URL` | client | Server base URL, e.g. `https://<server>:8791`. Required by the installer; persisted as `koshaUrl` in `~/.config/kosha/sync.json`. |
```

- [ ] **Step 6: Full test suite + commit**

Run: `npm test`
Expected: all suites green.

```bash
git add tests/connectors.test.ts connectors/install.sh docs/connectors-runbook.md docs/setup.md
git commit -m "feat(connectors): ask before uploading existing sessions; require KOSHA_URL"
```

---

### Task 4: README — cross-agent recall transcript

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Insert the transcript block**

In `README.md`, insert between the closing `</p>` of the intro block and
`## Demo`:

```markdown
## Example session (illustrative)

```text
claude  ▸ mcp__kosha__remember("staging deploy window is Tuesday and Thursday, never Friday")
kosha   ✓ saved [fact] — entity: arjun

pi      ▸ mcp__kosha__recall("when can we deploy to staging?")
kosha   ✓ staging deploy window: Tuesday and Thursday (fact, current)
```

One agent saves it; every other agent and person recalls it. That is the pitch —
the graph below is how it looks from the dashboard.
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs(readme): cross-agent recall example transcript"
```

---

### Task 5: Genericize internal names in public docs

**Files:**
- Modify: `docs/setup.md`
- Modify: `docs/users.md`
- Modify: `README.md`
- Modify: `docs/connectors-runbook.md`
- Modify: `web/README.deploy.md`

- [ ] **Step 1: `docs/setup.md`**

Replacements (exact strings → new strings):

1. `Kosha lives in one Postgres with pgvector ≥ 0.8, on devserver:` →
   `Kosha lives in one Postgres with pgvector ≥ 0.8, on your server host:`
2. `ssh zosma@<devserver-tailnet-ip> 'docker run -d --name company-brain-db \` →
   `ssh <user>@<your-host> 'docker run -d --name company-brain-db \`
3. `  -p <devserver-tailnet-ip>:5435:5432 pgvector/pgvector:0.8.7-pg18-trixie'` →
   `  -p <your-host>:5435:5432 pgvector/pgvector:0.8.7-pg18-trixie'`
4. `DSN from any machine on Tailscale: \`postgres://brain:<password>@<devserver-tailnet-ip>:5435/brain\`` →
   `DSN from any machine on Tailscale: \`postgres://brain:<password>@<your-host>:5435/brain\``
5. `pi mcp add kosha --url https://devserver:8791/api/mcp` →
   `pi mcp add kosha --url https://<server>:8791/api/mcp`
6. `## 3. Admin (devserver only)` → `## 3. Admin (server host)`
7. `curl -s http://<cachyos-tailnet-ip>:8001/v1/models` →
   `curl -s http://<gpu-host>:8001/v1/models`
8. `curl -s http://<cachyos-tailnet-ip>:8001/v1/embeddings` →
   `curl -s http://<gpu-host>:8001/v1/embeddings`

- [ ] **Step 2: `docs/users.md`**

Replace:

```
npm run add-user -w web -- --email someone@zosma.ai --name "Someone" --entity someone
```

with:

```
npm run add-user -w web -- --email someone@your-company.com --name "Someone" --entity someone
```

- [ ] **Step 3: `README.md`**

Replace:

```
![How kosha remembers](docs/images/architecture.svg) It runs on devserver — deployment steps are in
[web/README.deploy.md](web/README.deploy.md). It shares the same Postgres as the server library; agents reach kosha through
the MCP server at `/api/mcp`, authenticated with OAuth, never with the DSN.

Add a person with the add-user script on devserver:

```bash
npm run add-user -w web -- --email someone@zosma.ai --name "Someone" --entity someone
```
```

with:

```
![How kosha remembers](docs/images/architecture.svg) It shares the same Postgres
as the server library; agents reach kosha through the MCP server at `/api/mcp`,
authenticated with OAuth, never with the DSN.

Add a person on the server host:

```bash
npm run add-user -w web -- --email someone@your-company.com --name "Someone" --entity someone
```
```

- [ ] **Step 4: `docs/connectors-runbook.md`**

Replace `## devserver nightly job` with `## Server nightly job`.

- [ ] **Step 5: `web/README.deploy.md`**

Replacements (exact strings → new strings):

1. `Deployment runs on devserver (`zosma@devserver`).` → `Deployment runs on your server host (`<user>@<your-host>`).`
2. `The repo lives at `~/code/kosha` on devserver,` → `The repo lives at `~/code/kosha` on your server host,`
3. `ssh zosma@devserver 'set -a;` → `ssh <user>@<your-host> 'set -a;`
4. ``/home/zosma/.config/kosha-web.env`` → ``/home/<user>/.config/kosha-web.env``
5. ``<devserver-tailnet-ip>`` → ``<your-host-tailnet-ip>``
6. `# devserver has no /usr/bin/npm` → `# the server host has no /usr/bin/npm`
7. `loginctl enable-linger zosma` → `loginctl enable-linger <user>`
8. `https://devserver:8791` (×2) → `https://<your-host>:8791`

Historical step references ("Task 14's steps", deploy dates) stay as-is.

- [ ] **Step 6: Verify + commit**

Run: `grep -rn "devserver\|cachyos\|zosma\.ai" README.md web/README.deploy.md docs/setup.md docs/users.md docs/connectors-runbook.md docs/install.md`
Expected: no matches (CONTEXT.md and AGENTS.md are internal — not checked). The dot in `zosma\.ai` is escaped on purpose: the public org name `zosmaai` in clone/Pages/marketplace URLs must stay and would otherwise match.

```bash
git add README.md web/README.deploy.md docs/setup.md docs/users.md docs/connectors-runbook.md
git commit -m "docs: placeholder internal hostnames and emails in public docs"
```

---

### Task 6: Verify, PR, merge, deploy check

**Files:** none (verification + git operations)

- [ ] **Step 1: Full gates in the worktree**

```bash
npm test && npm run typecheck
```

Expected: green.

- [ ] **Step 2: Manual installer check (tty paths)**

In a real terminal:

```bash
tmp=$(mktemp -d); mkdir -p "$tmp/.pi/agent/sessions"; echo x > "$tmp/.pi/agent/sessions/s1.jsonl"
HOME="$tmp" KOSHA_URL=http://x.invalid KOSHA_UPLOAD_TOKEN=t script -qec 'bash connectors/install.sh' /dev/null
```

Answer `n` → expect `installed. Existing sessions were NOT uploaded.` and the
manual-command line. Repeat answering `y` → expect `Full backup running in the
background.` (upload to the invalid host fails silently — that is fine).
Clean up: `rm -rf "$tmp"`.

- [ ] **Step 3: Docker build smoke test**

```bash
docker build -t kosha-adam-feedback-smoke . && docker rmi kosha-adam-feedback-smoke
```

Expected: build succeeds (validates `npm ci` + `npm run build -w web` in the
image). If the daemon is unavailable, note it and move on.

- [ ] **Step 4: Push, PR, merge**

```bash
git push -u origin fix/adam-feedback
gh pr create --title "Address external feedback: docker onboarding, connector consent, docs" --body "$(git log main..HEAD --oneline | sed 's/^/- /')"
gh pr merge --merge --delete-branch
```

- [ ] **Step 5: Docs site check**

Wait for GitHub Pages to rebuild from `/docs` on main, then fetch
`https://zosmaai.github.io/kosha/` and confirm the Server page shows the
compose-first structure.

---

### Task 7: Draft the reply to Adam (user sends manually)

**Files:** none

- [ ] **Step 1: Draft and present**

After merge + Pages check, draft a short reply to Adam in chat: thank him,
confirm each of his five points (what changed, in one line each), note what was
deliberately left as-is and why (no boot-time endpoint validation; backup
consent prompt instead of a new-sessions mode), and sign as Arjun. Present it
in chat for Arjun to copy and send himself — do not send anything.