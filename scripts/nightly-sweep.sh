#!/usr/bin/env bash
# Nightly: distill everything in ~/kosha-staging, then delete processed files.
# Loops entity dirs; within each, the <harness>/ subdir picks the parser.
set -euo pipefail
STAGING="${KOSHA_STAGING_DIR:-$HOME/kosha-staging}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"
for entity_dir in "$STAGING"/*/; do
  entity="$(basename "$entity_dir")"
  for harness in pi claude opencode; do
    dir="$entity_dir$harness"
    [ -d "$dir" ] || continue
    files=$(find "$dir" -type f -name '*.jsonl' -print -quit)
    [ -n "$files" ] || continue
    echo "== $entity/$harness"
    npm run backfill -- --entity "$entity" --format "$harness" --sessions "$dir/*.jsonl" --cleanup
  done
  # Legacy flat staging (pre-connectors): .jsonl directly under the entity
  # dir — default pi parser, per spec.
  if [ -n "$(find "$entity_dir" -maxdepth 1 -type f -name '*.jsonl' -print -quit)" ]; then
    echo "== $entity (flat)"
    npm run backfill -- --entity "$entity" --sessions "$entity_dir*.jsonl" --cleanup
  fi
done