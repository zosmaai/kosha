#!/bin/sh
set -u
# WAL streaming runs in a supervised loop; the control API is the foreground
# process so compose restart policy covers the whole container.
(
  while true; do
    # Resolve the destination secret each pass: it may be stored after this
    # container starts, and a miss makes wal-receive exit immediately so the
    # loop retries. (resolve-env.ts emits shell-quoted KEY='value' lines.)
    if node_modules/.bin/tsx src/backup/resolve-env.ts > /tmp/walg.env 2>/dev/null; then
      set -a
      . /tmp/walg.env
      set +a
    fi
    wal-g wal-receive
    echo "[backup-sidecar] wal-receive exited ($?); restarting in 5s"
    sleep 5
  done
) &
exec node_modules/.bin/tsx src/backup/api.ts