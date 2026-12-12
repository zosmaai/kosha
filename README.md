# pi-company-brain

One curated memory for the whole company. Humans and agents at the same
level, one Postgres, three pi tools.

## What it stores

Only durable, reusable knowledge, tagged by category:

- `fact` — durable facts, preferences, how things are done here
- `lesson` — a mistake made, and what not to do
- `howto` — a procedure that was done and corrected

Writes are agent-initiated and curated: nothing is captured automatically.
When knowledge is corrected, the old entry is marked superseded and recall
returns the current version.

## Tools

| Tool | Purpose |
|---|---|
| `brain_remember` | Store one memory (deduped and supersession-checked) |
| `brain_recall` | Hybrid search over the whole company brain |
| `brain_profile` | Everything known about one person or agent |

## Setup

See [docs/setup.md](docs/setup.md).

## Development

```bash
npm install
npm test          # unit tests, no database needed
npm run typecheck
```
