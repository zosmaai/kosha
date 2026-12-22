---
title: Server
nav_order: 5
---


One Postgres with pgvector, one Next.js app, one service. Nothing else.

## Docker compose (default)

From a clone of this repo:

```bash
cp .env.example .env   # fill in KOSHA_ENDPOINT + model ids, then:
docker compose pull && docker compose up -d
```

`docker compose pull` fetches the published `ghcr.io/zosmaai/kosha` image
(pin a version with `KOSHA_IMAGE_TAG=0.1.1` in `.env`); omit it to build the app
from source.

Serves on `:8791` (override `KOSHA_PORT` in `.env`). Postgres+pgvector and the
app are both containers; the schema migration runs on boot. Everything below is
the manual, self-managed alternative — same result, more control.

## Manual setup (advanced)

### 1. Database

```bash
docker run -d --name company-brain-db \
  -e POSTGRES_PASSWORD=<password> -e POSTGRES_USER=brain -e POSTGRES_DB=brain \
  -p <tailnet-ip>:5435:5432 pgvector/pgvector:0.8.7-pg18-trixie
```

Publish on the tailnet IP, never on `0.0.0.0`. Schema: `npm run migrate` from
the repo with `KOSHA_DSN` set.

### 2. Environment file

`~/.config/kosha-web.env`, mode `0600`:

| Key | Notes |
|---|---|
| `KOSHA_DSN` | `postgres://brain:<password>@<tailnet-ip>:5435/brain` |
| `KOSHA_ENDPOINT` | OpenAI-compatible embeddings/LLM endpoint, e.g. llama-swap `http://<gpu-host>:8001/v1` |
| `KOSHA_LLM_MODEL` / `KOSHA_EMBEDDING_MODEL` | real ids from `/v1/models` — never assumed |
| `KOSHA_EMBEDDING_DIM` | probe the model (`/v1/embeddings`, length of one vector); baked into the schema |
| `KOSHA_ALLOWED_DOMAINS` | sign-in gate, see [users](users.md) |
| `KOSHA_AGENT_NAMES` | comma separated agent handles |
| `KOSHA_DECISION_ENDPOINT` / `KOSHA_DECISION_TIMEOUT_MS` | optional decision layer; unset disables it |
| `KOSHA_GLOBAL_SETTINGS` | set to `/dev/null` so the service user's pi settings can't leak in |
| `BETTER_AUTH_URL` / `NEXT_PUBLIC_BETTER_AUTH_URL` | both `https://<host>:8791`; the second is inlined at build time |
| `BETTER_AUTH_SECRET` | random string |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth client for sign-in |
| `MCP_RESOURCE_URL` | optional; defaults to `${BETTER_AUTH_URL}/api/mcp` |

### 3. Build

Auth tables must exist before anything else
(`npx auth@1.7.30 migrate --config ./src/lib/auth.ts -y` from `web/` with the
env loaded). The committed lockfile is in sync — `npm ci` works. Export the env
**around the build**: `NEXT_PUBLIC_BETTER_AUTH_URL` is inlined
and `betterAuth()` reads the secret at import time.

```bash
set -a; . ~/.config/kosha-web.env; set +a
npm install && npm run build -w web
```

### 4. Service

`~/.config/systemd/user/kosha-web.service`:

```ini
[Unit]
Description=kosha web
After=network-online.target

[Service]
WorkingDirectory=%h/kosha/web
EnvironmentFile=%h/.config/kosha-web.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/npm run start -- -H 127.0.0.1 -p 8791
Restart=always

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload && systemctl --user enable --now kosha-web
loginctl enable-linger $USER
```

Restart (don't just reload) after the auth migration or any env change: a
running service caches a failed schema check.

### 5. Publish on the tailnet

```bash
tailscale serve --bg --https=8791 http://127.0.0.1:8791
```

Add the Google redirect URI `https://<host>:8791/api/auth/callback/google` in
the Google Cloud console. Changing `NEXT_PUBLIC_BETTER_AUTH_URL` later means a
rebuild, not just a restart.

### 6. Verify

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8791/          # 200
curl -si -X POST https://<host>:8791/api/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' | head -5
```

The MCP probe must answer **401** with a `www-authenticate` header pointing at
`/.well-known/oauth-protected-resource/api/mcp`. A `200` there is a security
regression.

Then point clients at it: [install](install.md).