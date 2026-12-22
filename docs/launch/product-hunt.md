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
- [x] demo.gif re-compressed under 5 MB for PH upload (gifsicle --lossy=20, 4.5 MB, 448 frames unchanged, 2026-12-22)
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