# Whole-cluster restore target (Phase 8 / E1). Stock pgvector image + pinned
# WAL-G; the entrypoint waits for the sidecar's marker, restores, and starts
# postgres in recovery. Same base image as the main db service.
FROM pgvector/pgvector:0.8.7-pg18-trixie
ADD https://github.com/wal-g/wal-g/releases/download/v3.0.10/wal-g-pg-24.04-amd64 /usr/local/bin/wal-g
RUN echo "481204eec9ca4418be345eea39da8dc6ff9cbcb16c7c259294b50477dc62f377  /usr/local/bin/wal-g" | sha256sum -c - \
 && chmod +x /usr/local/bin/wal-g
COPY docker/db-restore/entrypoint.sh /usr/local/bin/kosha-db-restore-entrypoint
ENTRYPOINT ["/usr/local/bin/kosha-db-restore-entrypoint"]