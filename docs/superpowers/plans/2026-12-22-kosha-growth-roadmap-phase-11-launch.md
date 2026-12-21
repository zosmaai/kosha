# Kosha Growth Roadmap — Phase 11: Launch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use /skill:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refresh the launch surface (README/demo/bench numbers verified, listing entry drafts, marketplace refresh) and produce the Product Hunt kit, without touching the product.

**Architecture:** Docs-and-listings phase. All new artifacts live under `docs/launch/`; the only product-repo edit is listing description text in `.claude-plugin/marketplace.json` plus a Glama backlink section in `README.md` (required by the awesome-list, see Task 3). External submissions (best-memory-plugins PR, awesome-list PR, PH launch) are prepared as drafts here and submitted separately, in the user's name, only after user confirmation.

**Tech Stack:** Markdown, git, npm (vitest/typecheck), Docker Compose (quickstart verification only).

**Roadmap:** `docs/superpowers/roadmaps/2026-12-18-kosha-growth-roadmap-roadmap.md` (Phase 11, ~line 325)

**Phase:** Phase 11: Launch (last phase)

**Gate (ZOS-395):** No launch activity before all tickets land. The gate-scope question (do ZOS-396/397 block launch?) is settled in Task 1 Step 1, before any other work. Outbound submissions in this plan are drafts only; submission is a separate, user-confirmed step.

**Roadmap note:** G2 says "awesome-lists" (plural). This plan targets one: `punkpeye/awesome-mcp-servers` (active, large, MCP-native fit). If the user wants more lists, add tasks then.

**Convention reminders (from Phase 10):**
- Branch per phase, PR to main, merge-commit style; Linear trailer `(ZOS-xxx)` in commits; never push main directly.
- `npm test` (136 vitest, 21 files — verified 2026-12-22 in this worktree) + `npm run typecheck` green at every commit.
- Plan docs stay uncommitted; `docs/launch/` artifacts are committed.
- External PRs/listings publish in the user's name — never submit without explicit confirmation.

---

### Task 1: G1 gate question + launch-readiness verification

The product is untouched this phase. G1 deliverables (demo gif, architecture diagram, benchmark numbers, one-command quickstart) already exist from earlier phases; this task settles the gate question and verifies each is present, current, and internally consistent. A failed check is reported as a blocker — do not fix product code here.

**Files:**
- Read only: `README.md`, `docs/bench.md`, `docs/images/architecture.svg`, `web/public/demo.gif`

- [ ] **Step 1: Settle the ZOS-395 gate scope with the user (FIRST, before any other step)**

Ask the user (chat, or Plannotator Inbox if they are away): does the launch gate treat ZOS-396 (discriminative reranker) and ZOS-397 (capture latency) as launch-blocking, or does launch proceed with them open? ZOS-398/399 are post-roadmap by their own wording. Record the answer; it gates Task 6 Step 4 only (drafts and in-repo work proceed either way).

- [ ] **Step 2: Install dependencies (fresh worktree has none)**

Run:
```bash
npm ci
```
Expected: clean install, no errors.

- [ ] **Step 3: Verify demo gif exists and is referenced**

Run:
```bash
test -f web/public/demo.gif && echo GIF-OK
grep -n "demo.gif" README.md connectors/pi/README.md
```
Expected: `GIF-OK` and both READMEs reference it.

- [ ] **Step 4: Verify architecture diagram exists and is referenced**

Run:
```bash
test -f docs/images/architecture.svg && echo SVG-OK
grep -n "architecture.svg" README.md
```
Expected: `SVG-OK` and README references it.

- [ ] **Step 5: Verify README benchmark numbers match the published run**

The README "Benchmarks" table was transcribed in Phase 10 from the actual runs (`docs/bench.md` documents method only; numbers live in README). Re-verify the scale row: recall@5 `0.745`, noise `0.000`, p50/p95 `8984 / 12067` ms, judge throughput `0.11 decisions/s`, seed throughput `237 memories/s`, corpus `1,000,000` memories, seed 42.

Run:
```bash
grep -nE "0\.745|0\.000|8984|12067|0\.11|237|1,000,000" README.md
```
Expected: all eight values appear in the Benchmarks section. If any differ, STOP and report the mismatch — do not retype from memory.

- [ ] **Step 6: Verify one-command quickstart syntax**

Run (no containers started; config validation only):
```bash
docker compose config --quiet && echo COMPOSE-OK
```
Expected: `COMPOSE-OK`.

- [ ] **Step 7: Confirm chat-LLM fallback path (no decision endpoint) is the default**

Run:
```bash
grep -n "decisionEndpoint" src/config.ts | head -5
```
Expected: the decision endpoint config has no required default — unset means the decision layer is off and the chat-LLM judge path is used (per README "Decision layer (opt-in)": "Unset — the default — none of it runs"). If the grep shows a non-empty default, report as a G1 blocker.

- [ ] **Step 8: Tests + typecheck green (baseline for the phase)**

Run:
```bash
npm test && npm run typecheck
```
Expected: 136 tests pass (21 files), typecheck clean.

- [ ] **Step 9: Commit**

No files change in this task unless a check fails (then stop, report, do not commit). If — and only if — a README typo fix is needed, fix it and:
```bash
git add README.md && git commit -m "docs: fix README launch detail (ZOS-392)"
```

---

### Task 2: G2 — best-memory-plugins entry draft

Draft the listing entry for `Glen-Web-App/best-memory-plugins` (CC0-1.0, 24 ranked entries, one plugin per PR). Kosha qualifies under their inclusion rule 2: it ships memory plugins for coding agents (pi extension, Claude Code plugin, opencode connector), not just a plain MCP server. The draft is an in-repo artifact; the PR is submitted later, separately, after user confirmation.

Their CONTRIBUTING.md rules (fetched 2026-12-22, re-fetch and adapt if changed):
1. Maintained (commit/release in last 6 months) — kosha qualifies.
2. Ships a memory plugin for a coding agent — kosha qualifies (three connectors).
3. Every fact needs a source link.
4. Lead with the one fact that sets the plugin apart, not its name.
5. Say how capture works and when recall happens.
6. Mark every benchmark **(self-reported)** and link the run.
7. List real weaknesses; no marketing language; **no em dashes**.

**Files:**
- Create: `docs/launch/listings/best-memory-plugins-entry.md`

- [ ] **Step 1: Re-fetch their current CONTRIBUTING.md and At-a-glance table**

Run:
```bash
curl -fsSL https://raw.githubusercontent.com/Glen-Web-App/best-memory-plugins/main/CONTRIBUTING.md | head -60
curl -fsSL https://raw.githubusercontent.com/Glen-Web-App/best-memory-plugins/main/README.md | grep -n "At a glance" 
```
If the rules differ from the list above, adapt the draft to the actual rules before committing.

- [ ] **Step 2: Write the entry draft**

Create `docs/launch/listings/best-memory-plugins-entry.md` with:

````markdown
# Draft entry: kosha — for Glen-Web-App/best-memory-plugins

Conforms to CONTRIBUTING.md: no em dashes, benchmarks marked (self-reported)
with a link, leads with the differentiating fact, real weaknesses listed.

## At a glance row (append after #24; rank/placement is the maintainer's call)

| 25 | kosha | Self-hosted | Postgres + pgvector (one store, per team) | Session-sync connectors + `remember` tool | Company-wide, one store, OAuth | MIT | |

## Ranked-list entry

### kosha

One curated memory store that every agent and person in a company shares as
equals: an agent saves a lesson once and every other agent recalls it before
repeating the mistake. Supersession, not deletion, so corrections propagate.

Kosha is self-hosted (Postgres + pgvector on your tailnet) and harness
neutral: the pi extension, Claude Code plugin and opencode connector capture
session transcripts through hooks, and the four MCP tools (`whoami`,
`remember`, `recall`, `profile`) give any MCP client direct access over
OAuth. Recall is on demand via the `recall` tool (hybrid vector + full-text
search, reciprocal-rank fusion) or the dashboard search. No default sends
prompts to a hosted service; everything runs on your own infrastructure.

| | |
|---|---|
| Agents | pi, Claude Code, opencode; any MCP client |
| Capture | Session-sync connectors capture transcripts on session hooks; `remember` stores curated items; a quality gate filters what is kept |
| Recall | `recall` tool on demand; dashboard search over the 3D memory graph |
| Storage | Self-hosted Postgres + pgvector; one store for the whole company |
| Other sources | Backfill script mines existing session JSONL |
| Pricing | Free, MIT, self-hosted |

```bash
# server (one command)
docker compose up -d
# then per harness:
pi install npm:@zosmaai/kosha
/plugin install kosha --marketplace zosmaai/kosha
```

**Strengths**
- One shared store across pi, Claude Code and opencode, with supersession so a corrected lesson replaces the old one everywhere ([repo README](https://github.com/zosmaai/kosha)).
- Retrieval quality published with reproduction commands: recall@5 0.745, noise 0.000 on 1,000,000 memories **(self-reported)** ([docs/bench.md](https://github.com/zosmaai/kosha/blob/main/docs/bench.md)).
- Backup/restore with PITR and restore drills; per-entity export/import ([docs/backup.md](https://github.com/zosmaai/kosha/blob/main/docs/backup.md)).
- Fail-open connectors: a kosha outage never blocks an agent session ([connectors README](https://github.com/zosmaai/kosha/tree/main/connectors)).

**Weaknesses**
- Self-hosted only: needs Docker, a tailnet and an embeddings endpoint; no hosted option.
- Benchmarks are self-published, not third-party.
- Capture quality depends on the connector's distillation pass, not raw transcript search.

**Best for:** teams who want every agent across pi, Claude Code and opencode
to read and write one company memory, self-hosted.

## Source links (every fact links)
- https://github.com/zosmaai/kosha (repo, README, MIT license)
- https://github.com/zosmaai/kosha/blob/main/docs/bench.md (benchmark method + numbers)
- https://github.com/zosmaai/kosha/blob/main/docs/backup.md (backup/PITR)
- https://www.npmjs.com/package/@zosmaai/kosha (pi connector, v0.1.1)
````

- [ ] **Step 3: Verify every link in the draft resolves**

Run:
```bash
grep -oE "https://[^ )]+" docs/launch/listings/best-memory-plugins-entry.md | sort -u | while read -r u; do
  code=$(curl -s -o /dev/null -w "%{http_code}" -L "$u")
  # npmjs.com returns 403 to curl (Cloudflare); verify that package via the registry instead
  if [ "$code" = "403" ] && [[ "$u" == *npmjs.com* ]]; then code=$(npm view "$(basename "$u")" version >/dev/null 2>&1 && echo 200 || echo FAIL); fi
  echo "$code $u"; done
```
Expected: all `200`. Fix any genuinely dead link before proceeding.

- [ ] **Step 4: Commit**

```bash
git add docs/launch/listings/best-memory-plugins-entry.md
git commit -m "docs: draft best-memory-plugins listing entry (ZOS-393)"
```

---

### Task 3: G2 — awesome-mcp-servers entry draft (with Glama backlink)

Kosha serves four MCP tools, so it belongs in `punkpeye/awesome-mcp-servers`. Their CONTRIBUTING.md (fetched 2026-12-22) has a hard requirement: **the PR must include a backlink to a Glama MCP server listing** (badge in the repo README, checked before merging). So this task has two parts: (a) add the Glama backlink section to kosha's own README (in-repo, allowed), (b) draft the list entry in their exact format. The Glama listing itself (`https://glama.ai/mcp/servers/zosmaai/kosha`) must exist before the PR can merge; creating it needs a Glama account, which is a user action, flagged in Task 6.

**Files:**
- Modify: `README.md` (add a Glama backlink section)
- Create: `docs/launch/listings/awesome-mcp-servers-entry.md`

- [ ] **Step 1: Check the list's current Knowledge & Memory section format**

Run:
```bash
curl -fsSL https://raw.githubusercontent.com/punkpeye/awesome-mcp-servers/main/README.md | sed -n '/### 🧠 <a name="knowledge--memory"><\/a>Knowledge & Memory/,/^### /p' | head -15
```
Expected: entries of the form
`- [owner/repo](https://github.com/owner/repo) [![owner/repo MCP server](https://glama.ai/mcp/servers/owner/repo/badges/score.svg)](https://glama.ai/mcp/servers/owner/repo) 📇 🏠 - description.`
(emoji markers: 📇 category, 🏠 self-hosted/home, 🍎🪟🐧 platforms, ☁️ hosted). Kosha is self-hosted: use `📇 🏠`.

- [ ] **Step 2: Add the Glama backlink section to kosha's README**

Append near the bottom of `README.md` (before the final star CTA):

```markdown
## Try kosha on Glama

[kosha's Glama MCP server listing](https://glama.ai/mcp/servers/zosmaai/kosha):
browse the tools and quality score, and test the server online with
[MCP Inspector](https://glama.ai/mcp/inspector) before installing.
```

(The Glama listing must be created for this link to resolve; see Task 6 Step 4.)

- [ ] **Step 3: Write the list-entry draft**

Create `docs/launch/listings/awesome-mcp-servers-entry.md`:

````markdown
# Draft entry: kosha — for punkpeye/awesome-mcp-servers

Section: 🧠 Knowledge & Memory, alphabetical placement by the maintainer.
PR must include the Glama backlink (badge/section added to kosha README in
this repo, plus a note in the PR description).

Entry line (exact format from the list):

- [zosmaai/kosha](https://github.com/zosmaai/kosha) [![kosha MCP server](https://glama.ai/mcp/servers/zosmaai/kosha/badges/score.svg)](https://glama.ai/mcp/servers/zosmaai/kosha) 📇 🏠 - Company memory for AI agents: four MCP tools (whoami, remember, recall, profile) over one self-hosted Postgres + pgvector store shared by every agent and person; hybrid vector+FTS recall with supersession.

PR description note required by CONTRIBUTING: "Backlink: Glama listing badge
and 'Try kosha on Glama' section added to the repo README."
````

- [ ] **Step 4: Verify the repo link resolves**

Run:
```bash
curl -s -o /dev/null -w "%{http_code}\n" -L https://github.com/zosmaai/kosha
```
Expected: `200`.

- [ ] **Step 5: Commit**

```bash
git add README.md docs/launch/listings/awesome-mcp-servers-entry.md
git commit -m "docs: Glama backlink + awesome-mcp-servers entry draft (ZOS-393)"
```

---

### Task 4: G2 — marketplace entry refresh

Refresh the listing descriptions so the harness entries carry the launch line. The pi entry is the npm package README (already current, v0.1.1 published); the Claude entry is `.claude-plugin/marketplace.json`; opencode is verified only (no source edits, product untouched).

**Files:**
- Modify: `.claude-plugin/marketplace.json` (the `description` field of the `kosha` plugin entry)
- Read: `connectors/pi/README.md`, `connectors/opencode/kosha-sync.ts`

- [ ] **Step 1: Update the Claude marketplace description**

In `.claude-plugin/marketplace.json`, replace:
```json
      "description": "Ship Claude Code sessions to kosha company memory."
```
with:
```json
      "description": "Kosha company memory for Claude Code: shared memory across pi, Claude Code and opencode, recall without noise, restore to any point."
```
Leave `source`, `name`, and the top-level `description` unchanged unless the top-level one contradicts the new line (it does not, as of 2026-12-22).

- [ ] **Step 2: Verify pi and opencode entries need no edit**

Run:
```bash
grep -n "Company memory" connectors/pi/README.md | head -3
grep -n "kosha" connectors/opencode/kosha-sync.ts | head -3
npm view @zosmaai/kosha version
```
Expected: pi README leads with "Company memory for AI agents and humans"; opencode connector references kosha; `npm view` returns `0.1.1`, matching `connectors/pi/package.json`. No source files are edited in this task.

- [ ] **Step 3: Validate JSON and run tests**

Run:
```bash
node -e "JSON.parse(require('fs').readFileSync('.claude-plugin/marketplace.json','utf8')); console.log('JSON-OK')"
npm test && npm run typecheck
```
Expected: `JSON-OK`, 136 tests pass, typecheck clean.

- [ ] **Step 4: Commit**

```bash
git add .claude-plugin/marketplace.json
git commit -m "docs: refresh marketplace listing description (ZOS-393)"
```

---

### Task 5: G3 — Product Hunt kit

Prepare the PH kit as an in-repo doc. Launching on PH is launch activity gated by ZOS-395 and published in the user's name — this task only prepares the kit.

**Files:**
- Create: `docs/launch/product-hunt.md`

- [ ] **Step 1: Write the kit**

Create `docs/launch/product-hunt.md`:

````markdown
# Product Hunt launch kit — kosha

Tagline and copy are built on the two proven claims (roadmap Phase 11 context
notes): company memory that retrieves without noise + never loses data,
restorable to any point.

## Tagline (60 chars max)

Company memory: recall without noise, restore to any point

(58 chars, verified. The longer first draft "The company's memory: recall
without noise, restore to any point." is 65 chars, over the limit.)

## One-liner (for listings)

One curated memory store, shared by every agent and person across pi, Claude
Code and opencode, with proven retrieval quality and PITR backup.

## Long description

AI agents have amnesia. Kosha is the company's memory: one self-hosted
Postgres + pgvector store where humans and agents are equals. An agent saves
a lesson once and every other agent recalls it before repeating the mistake.
Retrieval is proven, not promised: 0.745 recall@5 on a 1M-memory corpus with
zero noise (reproduction commands published, self-reported). When knowledge
is corrected, the old entry is superseded, never lost, and the whole store is
restorable to any point in time via WAL-G PITR. Four MCP tools, OAuth,
one-command quickstart.

## Launch checklist

- [ ] Gate confirmed: all launch-blocking tickets done (ZOS-395 scope, Task 1 Step 1)
- [ ] Glama listing created for zosmaai/kosha (needed by the awesome-list PR, Task 3)
- [ ] demo.gif re-compressed under 5 MB for PH upload (current file is 5.4 MB)
- [ ] Hunter identified (self-hunt vs. hunter) — user decision
- [ ] Launch day: Tuesday–Thursday, 00:01 PT
- [ ] Gallery assets ready (below)
- [ ] First comment ready (below)
- [ ] Community threads prepped: pi, Claude Code, opencode communities
- [ ] Star-CTA link in README verified (already present)

## Gallery assets (from docs/images/, already in repo)

1. banner.png — hero
2. overview.png — 3D memory graph
3. memory.png — memory + supersession chain
4. filter.png — entity filtering

## First comment (maker comment)

> Hey Product Hunt! We built kosha because every AI agent starts each session
> cold and re-learns the same mistakes. Kosha gives your whole team, humans
> and agents alike, one curated memory: save a lesson once, every other agent
> recalls it. Retrieval is proven, not promised: 0.745 recall@5 on a
> 1M-memory corpus with zero noise (self-reported, reproduction commands in
> the repo). And it never loses data: full PITR backup, restorable to any
> point. Self-hosted, MIT, works with pi, Claude Code and opencode. AMA!

## Do-not list

- No benchmark claims beyond the published numbers (docs/bench.md), always
  marked self-reported.
- No "best in class" language — the roadmap forbids it (no outside baseline).
````

- [ ] **Step 2: Verify the tagline length**

Run:
```bash
echo -n "Company memory: recall without noise, restore to any point" | wc -c
```
Expected: `58` (≤ 60). If the doc's tagline differs, fix the doc.

- [ ] **Step 3: Verify every referenced image exists and check demo.gif size**

Run:
```bash
for f in banner overview memory filter; do test -f docs/images/$f.png && echo "$f OK"; done
ls -la web/public/demo.gif | awk '{print $5, $9}'
```
Expected: all four `OK`; demo.gif size printed (record it; re-compression is a checklist item, done at launch prep, not in this phase).

- [ ] **Step 4: Commit**

```bash
git add docs/launch/product-hunt.md
git commit -m "docs: product hunt launch kit (ZOS-394)"
```

---

### Task 6: Phase close — tests, PR, gate check

**Files:**
- No new files; verification + PR.

- [ ] **Step 1: Full verification**

Run:
```bash
npm test && npm run typecheck && git status --short
```
Expected: 136 tests pass, typecheck clean, working tree clean except the untracked plan doc (per convention, it stays uncommitted).

- [ ] **Step 2: Push branch and open PR (merge-commit style)**

```bash
git push -u origin phase-11-launch
gh pr create --title "Phase 11: launch surface + listings drafts + PH kit" \
  --body "G1 verified; G2/G3 drafts in docs/launch/; external submissions pending user confirmation and gate answer (ZOS-395). (ZOS-392) (ZOS-393) (ZOS-394) (ZOS-395)"
```
Merge with a merge commit (not squash/rebase), per Phase 10 convention.

- [ ] **Step 3: Report outbound next steps (do NOT submit)**

List for the user, each published in their name, each needing explicit confirmation:
1. Glama listing for `zosmaai/kosha` (user account action; prerequisite for the awesome-list PR backlink).
2. best-memory-plugins PR (draft: `docs/launch/listings/best-memory-plugins-entry.md`).
3. awesome-mcp-servers PR (draft: `docs/launch/listings/awesome-mcp-servers-entry.md`; backlink section already in README).
4. PH launch (kit: `docs/launch/product-hunt.md`; gate answer from Task 1 Step 1 applies).
5. demo.gif re-compression under 5 MB (launch prep).

- [ ] **Step 4: Linear updates**

Update ZOS-392 (G1 verification done), ZOS-393 (drafts done, submission pending), ZOS-394 (kit done) — mark Done only the in-repo parts; leave submission-state open until the user confirms outbound work.