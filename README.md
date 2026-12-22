<p align="center"><img src="docs/images/banner.png" alt="kosha — the company's memory" width="100%"></p>

<h1 align="center">kosha</h1>

<p align="center">
  <strong>कोश</strong> (Sanskrit): a treasury, a repository, a sheath of knowledge.<br/>
  The company's memory — one curated store that every agent and person draws from and writes back to.<br/>
  Available for the top agent harnesses — <strong>pi, Claude Code, opencode</strong> — and any MCP client. Postgres + pgvector, four MCP tools.
</p>

## Why kosha?

AI agents have amnesia. Every session starts cold, every corrected mistake is
re-learned, and what one person's agent discovers never reaches the next.
**Kosha is the company memory** — one curated store where humans and agents are
equal: an agent saves a lesson once, and every other agent recalls it before
repeating the mistake. Not a transcript firehose — only durable knowledge, with
supersession instead of deletion. The best memory for humans and agents across
harnesses: pi, Claude Code, opencode, and any MCP client.

## Example session (illustrative)

```text
claude  ▸ mcp__kosha__remember("staging deploy window is Tuesday and Thursday, never Friday")
kosha   ✓ saved [fact] — entity: arjun

pi      ▸ mcp__kosha__recall("when can we deploy to staging?")
kosha   ✓ staging deploy window: Tuesday and Thursday (fact, current)
```

One agent saves it; every other agent and person recalls it. That is the pitch —
the graph below is how it looks from the dashboard.

## Demo

Recorded from the live app (fictional entities; the graph is real data from a throwaway store):

![kosha memory graph demo](web/public/demo.gif)

## Run the server (one command)

Dependencies: **Docker Engine with the Compose plugin** (`docker compose version`).
Nothing else — Postgres+pgvector and the app are both containers, and the schema
migration runs on boot.

```bash
git clone https://github.com/zosmaai/kosha && cd kosha
docker compose pull && docker compose up -d
```

The app image is published to GHCR as `ghcr.io/zosmaai/kosha` (`latest`, `edge`,
or a version tag) — `docker compose pull` fetches it instead of building the app
locally. Run the app container against your own Postgres without a clone:

```bash
docker run -d --name kosha -p 8791:8791 \
  -e KOSHA_DSN=postgres://brain:<password>@<db-host>:5432/brain \
  -e KOSHA_ENDPOINT=http://<gpu-host>:8001/v1 \
  -e KOSHA_LLM_MODEL=<model> -e KOSHA_EMBEDDING_MODEL=<model> \
  -e KOSHA_EMBEDDING_DIM=768 \
  ghcr.io/zosmaai/kosha:latest
```

Before the first memory write, set `KOSHA_ENDPOINT` plus real model ids in `.env`
(`cp .env.example .env`) — the server boots without them, but embeddings/LLM
calls fail at runtime (see [docs/server.md](docs/server.md)). Kosha serves on
`:8791` (override with `KOSHA_PORT`); put the host on your tailnet for private
access.

## Install

Kosha serves your tailnet only. Get on it first:

```bash
curl -fsSL https://tailscale.com/install.sh | sh && tailscale up
```

Then add the memory tools (`whoami`, `remember`, `recall`, `profile`) to your
harness — one browser sign-in with your company Google account:

```bash
# pi
pi mcp add kosha --url https://<server>:8791/api/mcp && pi mcp login kosha

# claude code
claude mcp add --transport http kosha https://<server>:8791/api/mcp   # then /mcp → Authenticate

# opencode
opencode mcp add kosha --url https://<server>:8791/api/mcp            # then /mcps → sign in
```

`<server>` is the MagicDNS name or tailnet IP of the machine running kosha web.
Not on your tailnet? Run your own instance — see
[docs/install.md](docs/install.md) for tailscale, headless sign-in and the
session-connector install.

For session sync (transcripts → company memory), install the connector for
your harness — one step each:

```bash
# claude code (in a session)
/plugin install kosha --marketplace zosmaai/kosha

# pi
pi install npm:@zosmaai/kosha
```

## What it stores

Only durable, reusable knowledge — never a transcript firehose. Every memory is
tagged with one of three categories:

- `fact` — durable facts, preferences, how things are done here
- `lesson` — a mistake that was made, and what not to do
- `howto` — a procedure that was done and corrected, so the next agent doesn't
  redo the correction

Writes are agent-initiated and curated: a quality gate decides what is worth
keeping. When knowledge is corrected, the old entry is marked **superseded** and
linked to its replacement; recall always returns the current version.

## Memory model

- **Entity** — a human or an agent. Entities are equal: an agent's memory is a
  first-class profile, not an appendage to a person.
- **Memory** — one curated item with category, content, embedding, full-text
  index, provenance (session / model / machine), and validity window.
- **Profile** — everything known about one entity, per category.

## Tools (MCP server)

| Tool | Purpose |
|---|---|
| `whoami` | Which entity this connection writes as |
| `remember` | Store one memory (deduped and supersession-checked) |
| `recall` | Hybrid vector + full-text search over the whole kosha |
| `profile` | Everything known about one person or agent |

## Architecture

Three thin pieces, no graph DB, no queues:

1. **Postgres + pgvector** — the single store. Embeddings for semantic search,
   built-in FTS for exact terms, combined with reciprocal-rank fusion.
2. **MCP server** (`web/src/lib/mcp-tools.ts`) — the four tools, behind OAuth.
3. **Backfill script** — mines existing session JSONL through the same write
   path, so prior work seeds the brain.

LLM calls (supersede/duplicate judgement, backfill distillation) and embeddings
go to an OpenAI-compatible endpoint (llama-swap on local GPUs). Model ids are
never assumed — configured explicitly. See [CONTEXT.md](CONTEXT.md).

## Decision layer (opt-in)

When `decisionEndpoint` is set, a decision-model endpoint adds calibrated
quality checks to the same write/read path: a durability gate and category
correction at ingestion, insert/duplicate/supersede judging (replacing the
chat-LLM judge), and a relevance rerank over recall results. Unset — the
default — none of it runs and kosha behaves exactly as before. Memory content
(the new item and the nearby memories it is compared with) and, on recall,
the query plus the matching memory text are sent to the decision endpoint over
plain HTTP. On the agent paths a failed decision call degrades safely
(blind insert, unchanged RRF order); a backfill chunk whose validate call
fails is counted failed and skipped — backfill is a re-runnable batch job,
so chunk failure is by design. Config and env keys: [docs/setup.md](docs/setup.md);
design: [the spec](docs/superpowers/specs/2026-12-13-kosha-decision-layer-design.md).

## Benchmarks

Retrieval quality proven by ablation + scale — not "best in class" (no
outside baseline yet). Method, pinned model ids, and exact reproduction
commands: [docs/bench.md](docs/bench.md).

**Ablation** — synthetic fixture corpus, 2026-12-22 **(self-reported; reproduce with the commands in [docs/bench.md](docs/bench.md))**:

| arm | recall@5 | precision@5 | noise | p50 (ms) | p95 (ms) |
|---|---|---|---|---|---|
| full | 0.889 | 0.343 | 0.010 | 5639 | 9511 |

**Scale** — 1,000,000 memories + link edges, seed 42, 2026-12-22,
devserver:

| metric | value |
|---|---|
| recall@5 | 0.745 |
| noise | 0.000 |
| p50 / p95 (ms) | 8984 / 12067 |
| judge throughput | 0.11 decisions/s |
| seed throughput | 237 memories/s |

## Web

![Overview](docs/images/overview.png)

A Next.js app in `web/` serves kosha over the tailnet: a 3D graph,
search/save memories, entity profiles, people administration, and the device
approval page.

| Explore | Entities | Memories |
|---|---|---|
| ![Explore](docs/images/explore.png) | ![Entity](docs/images/entity.png) | ![Memory](docs/images/memory.png) |
| Filter | Map | |
| ![Filter](docs/images/filter.png) | ![Map](docs/images/map.png) | |

The **Overview** page opens with the graph: every entity is one cluster, every
memory a dot coloured by category (fact / lesson / how-to). The entity filter is a
multi-select with a clear button; click an entity to zoom to its cluster, click a
dot to read the memory and its supersession chain. **Full screen** gives the whole
window to the graph.

## Architecture diagram

![How kosha remembers](docs/images/architecture.svg) It shares the same Postgres
as the server library; agents reach kosha through the MCP server at `/api/mcp`,
authenticated with OAuth, never with the DSN.

Add a person on the server host:

```bash
npm run add-user -w web -- --email someone@your-company.com --name "Someone" --entity someone
```

## Backup & portability

Replication-based backup/restore (WAL-G sidecar, PITR, restore drill) and
per-entity export/import live behind the admin dashboard and CLIs —
runbook: [docs/backup.md](docs/backup.md).

## Setup

Full docs: <https://zosmaai.github.io/kosha/> — install, connect, users, server.
In-repo: [docs/install.md](docs/install.md) · [docs/setup.md](docs/setup.md).

## Development

```bash
npm install
npm test          # unit tests, no database needed
npm run typecheck
```

See [AGENTS.md](AGENTS.md) for agent guidance and [CONTEXT.md](CONTEXT.md) for
infrastructure facts.

## Try kosha on Glama

[kosha's Glama MCP server listing](https://glama.ai/mcp/servers/zosmaai/kosha):
browse the tools and quality score, and test the server online with
[MCP Inspector](https://glama.ai/mcp/inspector) before installing.

---

⭐ If kosha saves your agent from repeating a mistake, [star the repo](https://github.com/zosmaai/kosha).
