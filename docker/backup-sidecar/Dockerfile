# Backup sidecar (Phase 8 / E1): node control API + supervised WAL-G streaming.
# The db container stays stock pgvector; this image mounts its volume read-only.
# node:24-trixie-slim (Debian trixie, glibc 2.41) satisfies the wal-g release
# binary (Ubuntu 24.04 / glibc 2.39); node:24-slim (bookworm, glibc 2.36) does not.
FROM node:24-trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# Pinned WAL-G release binary (pg build, Ubuntu 24.04 / glibc 2.39).
ADD https://github.com/wal-g/wal-g/releases/download/v3.0.10/wal-g-pg-24.04-amd64 /usr/local/bin/wal-g
RUN echo "481204eec9ca4418be345eea39da8dc6ff9cbcb16c7c259294b50477dc62f377  /usr/local/bin/wal-g" | sha256sum -c - \
 && chmod +x /usr/local/bin/wal-g
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/package-lock.json* ./web/
RUN npm ci
COPY src/ src/
COPY docker/backup-sidecar/entrypoint.sh /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]