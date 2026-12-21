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