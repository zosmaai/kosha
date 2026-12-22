#!/usr/bin/env bash
# C1 capture metrics: p95 capture-completion latency on the detached engine
# path (budget 2s) + judge-accepted candidate dump for human precision
# sampling (budget >= 0.9 relevant).
# Prereqs: server deployed; ~/.config/kosha/sync.json (url + token); engine
# installed at ~/.config/kosha/sync.mjs; psql + KOSHA_DSN for cleanup.
# Synthetic turns only (fictional company) — the Phase 1 privacy rule.
set -euo pipefail
: "${KOSHA_DSN:?set KOSHA_DSN for the candidate dump + cleanup}"
ENGINE="$HOME/.config/kosha/sync.mjs"
SYNC_JSON="$HOME/.config/kosha/sync.json"
URL="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$SYNC_JSON','utf8')).koshaUrl)")"
TOKEN="$(node -e "console.log(JSON.parse(require('fs').readFileSync('$SYNC_JSON','utf8')).token)")"
RUN="capture-metrics-$(date +%s)"

cleanup() {
  # Queue rows are transient — DELETE them (the no-hard-deletes invariant
  # governs memories). Deleting a 'processing' row does NOT stop the in-flight
  # worker, so wait for it to settle before superseding what it writes.
  if ! psql "$KOSHA_DSN" -q -c "DELETE FROM capture_queue WHERE provenance->>'session_id' = '$RUN' AND status = 'queued'" >/dev/null; then
    echo "CLEANUP FAILED: queued capture_queue rows for $RUN may remain" >&2
    exit 1
  fi
  deadline=$(( $(date +%s) + 60 ))
  while [ "$(psql "$KOSHA_DSN" -tAc "SELECT count(*) FROM capture_queue WHERE provenance->>'session_id' = '$RUN' AND status = 'processing'")" -gt 0 ] \
        && [ "$(date +%s)" -lt "$deadline" ]; do sleep 2; done
  # Supersession only — never DELETE memories. A failed supersede must be loud:
  # leaked synthetic rows would stay in production recall.
  if ! psql "$KOSHA_DSN" -q -c "UPDATE memories SET status='superseded', updated_at=now() WHERE provenance->>'session_id' = '$RUN' AND status='active'" >/dev/null; then
    echo "CLEANUP FAILED: rows for $RUN may still be active — supersede them manually" >&2
    exit 1
  fi
  if ! psql "$KOSHA_DSN" -q -c "DELETE FROM capture_queue WHERE provenance->>'session_id' = '$RUN'" >/dev/null; then
    echo "CLEANUP FAILED: capture_queue rows for $RUN may remain" >&2
    exit 1
  fi
}
trap cleanup EXIT

# An unreachable server makes the engine exit 0 (fail-open) and would measure
# latency as ~0 — never report that.
curl -sf -H "Authorization: Bearer $TOKEN" "$URL/api/whoami" >/dev/null \
  || { echo "server unreachable at $URL — aborting"; exit 1; }

# 16 synthetic turns (fictional "Harborline Freight"), one durable fact each.
turns=(
  "When does the dispatch board reset?|The dispatch board resets at 04:00 UTC daily; overdue loads roll into the next shift."
  "Who approves overtime at the Harborline depot?|Depot supervisors approve overtime up to 4 hours per week; beyond that needs the regional manager."
  "What is the retention window for cold-chain logs?|Cold-chain temperature logs are kept for 18 months to satisfy the pharma audit."
  "How do I flag a damaged container?|Flag damaged containers in the TMS with damage-code D12 before the load closes; photos attach to the claim."
  "When do driver settlements run?|Driver settlements run every Tuesday; GPS-verified miles must be submitted by Monday 18:00."
  "What radio channel is the night shift?|The night shift works channel 3; channel 1 is day operations only."
  "Where do customs documents go?|Customs documents go to the compliance share under /customs/{year}/{broker-ref}; nothing stays on local drives."
  "How often is the reefer fleet inspected?|Reefer units get a preventive inspection every 30 days or 15,000 miles, whichever comes first."
  "Who signs off on a rate exception?|Rate exceptions more than 8% below tariff need the pricing lead's sign-off in the TMS."
  "What is the escalation path for a stuck load?|Stuck loads escalate to the control tower after 30 minutes without a status update."
  "When does the fuel surcharge table update?|The fuel surcharge table updates the first Monday of each month from the DOE index."
  "How do I book a hazmat pickup?|Hazmat pickups need 24h notice, a plated driver, and the MSDS attached to the booking."
  "How are dock doors numbered?|Dock doors are numbered counter-clockwise from the office; door 13 is the out-of-gauge bay."
  "Who covers weekend dispatch?|Weekend dispatch rotates among the three senior controllers; the rota is pinned in #ops."
  "How long is undeliverable freight held?|Undeliverable freight is held 10 business days, then returns to origin or is scrapped per the customer contract."
  "What is the backup generator test schedule?|Backup generators at the DC run a load test every first Thursday at 10:00."
)

latencies=()
for turn in "${turns[@]}"; do
  prompt="${turn%%|*}"; reply="${turn#*|}"
  payload="$(node -e "console.log(JSON.stringify({prompt: process.argv[1], reply: process.argv[2], provenance: {machine: 'capture-metrics', session_id: process.argv[3]}}))" "$prompt" "$reply" "$RUN")"
  start="$(date +%s%N)"
  printf '%s' "$payload" | node "$ENGINE" capture --stdin
  end="$(date +%s%N)"
  latencies+=( $(( (end - start) / 1000000 )) )
done

# ZOS-397: the worker is async — wait for this run's queue rows to drain
# before dumping candidates, or the dump races the worker. >=240s: 16
# sequential rows at the Phase 5 per-call range (~63-119s) plus tick latency.
deadline=$(( $(date +%s) + 240 ))
while true; do
  pending="$(psql "$KOSHA_DSN" -tAc "SELECT count(*) FROM capture_queue WHERE provenance->>'session_id' = '$RUN' AND status IN ('queued','processing')")"
  failed="$(psql "$KOSHA_DSN" -tAc "SELECT count(*) FROM capture_queue WHERE provenance->>'session_id' = '$RUN' AND status = 'failed'")"
  if [ "$failed" -gt 0 ]; then
    echo "GATE FAILED: $failed queue row(s) failed for $RUN — inspect capture_queue"; exit 1
  fi
  [ "$pending" -eq 0 ] && break
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "GATE FAILED: queue not drained within 240s ($pending pending)"; exit 1
  fi
  sleep 2
done

# p95 = value at ceil(0.95 * n), 1-based (n=16 -> the maximum; conservative).
mapfile -t sorted < <(printf '%s\n' "${latencies[@]}" | sort -n)
idx=$(( (95 * ${#sorted[@]} + 99) / 100 ))
p95="${sorted[idx-1]}"
echo "capture-completion latency (ms): ${latencies[*]}"
echo "p95=${p95}ms (budget 2000ms)"
gate=0
[ "$p95" -le 2000 ] || { echo "GATE FAILED: p95 > 2000ms — report the per-call numbers; do not loosen the budget without a product decision."; gate=1; }

echo ""
echo "judge-accepted candidates (human precision sample — rate each relevant/not, need >= 0.9):"
psql "$KOSHA_DSN" -tAc "SELECT content FROM memories WHERE provenance->>'session_id' = '$RUN' AND status = 'active' ORDER BY created_at" | nl
echo ""
echo "run tag: $RUN (rows superseded on exit)"
exit "$gate"
