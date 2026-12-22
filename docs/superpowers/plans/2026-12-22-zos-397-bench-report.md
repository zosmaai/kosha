# ZOS-397 capture-latency bench gate — 2026-12-22

Branch: `zos-397-async-capture` (zosmaai/kosha) — PR: https://github.com/zosmaai/kosha/pull/25

## Verdict

**GATE PASS** — p95 capture-completion latency 1421 ms vs 2000 ms budget. Judge-accepted
candidate dump: 17 rows, all relevant by quick read (precision 1.0 vs 0.9 budget).
Harness exit code 0; cleanup succeeded (queue rows deleted, memory rows superseded).

## Run

- Run tag: `capture-metrics-1797906604`
- Harness: `scripts/capture-metrics.sh` from omarchy against devserver kosha-web
  (temporarily pointed at `kosha_bench` DB), engine `~/.config/kosha/sync.mjs`.
- 16 synthetic turns (fictional "Harborline Freight").

### Per-call latencies (ms)

```
308 213 187 279 237 131 465 1421 1137 97 105 98 155 98 100 99
```

- p95 = 1421 ms (n=16 → index ceil(0.95·16) = the maximum).
- Slowest pair (1421, 1137 ms) occurred mid-run; remaining calls ≤ 465 ms.

### Judge-accepted candidates

17 rows dumped (turn 13 split into two: dock-door numbering + door 13 bay).
All 17 read as relevant paraphrases of the source turns. Samples:

1. "The dispatch board resets daily at 04:00 UTC, and any overdue loads roll over into the next shift."
2. "Cold-chain temperature logs are retained for 18 months to satisfy pharmaceutical audit requirements."
12. "Booking a hazardous materials (hazmat) pickup requires 24 hours' advance notice, a hazmat-plated driver, and the MSDS attached to the booking."

## Deviations / notes

- The bench DB's `user` table was stale (only `id` column) from an earlier bench run,
  so `npm run migrate`'s `CREATE TABLE IF NOT EXISTS` skipped it and better-auth's
  schema check failed. Fixed by dropping the stale `user`/`agent_tokens`-adjacent
  tables in **kosha_bench only** and re-applying: schema.sql via migrate, plus the
  better-auth/oauth table schemas copied structure-only (pg_dump --schema-only) from
  brain, plus the sync token's sha256 hash row and its user row copied into bench
  (token value never left the remote process env; nothing printed). Brain untouched.
- Service env (`~/.config/kosha-web.env`) was edited only for the DB name
  (`brain` → `kosha_bench` on the KOSHA_DSN line) during the bench window.

## Restore verification (devserver)

- `~/.config/kosha-web.env` restored from `.bak-zos397` (KOSHA_DSN back to `.../brain`);
  backup file left in place as instructed.
- `git -C ~/code/kosha` at `0a4a97b08c55de1462129b50e98b8e081e33d0db` (detached HEAD,
  exact recorded commit), tree clean (0 modified files).
- Rebuilt with restored env (`npm run build -w web`), `systemctl --user restart kosha-web`.
- `/api/whoami` with the sync.json token returned 200 against the restored service.
