# Deploying kosha web

Deployment runs on devserver (`zosma@devserver`). These are Task 14's steps from
`docs/superpowers/plans/2026-12-13-kosha-web-phase-1-web-auth-api.md`. Steps 1-4
were deployed on 2026-12-13; what remains is the Google console redirect URI
and the step-6 manual checklist (guide §5).

## 1. Build

The repo lives at `~/code/kosha` on devserver, **not** `~/code/pi-packages/kosha`:
`~/code/pi-packages` is its own npm workspace root (`workspaces: ["*"]`), so a
kosha checkout inside it gets absorbed — `npm run -w web` resolves against the
parent root and installs hoist into the shared tree.

The committed `package-lock.json` is stale relative to `package.json` (deps were
added after task 2 without a lock refresh), so `npm ci` fails on a clean
checkout; use `npm install` until the lock is regenerated. Do step 2 first and
export the env file around the build — `NEXT_PUBLIC_BETTER_AUTH_URL` is inlined
at build time, and `betterAuth()` wants `BETTER_AUTH_SECRET` at import time:

```bash
ssh zosma@devserver 'set -a; . ~/.config/kosha-web.env; set +a; \
  cd ~/code/kosha && npm install && npm run build -w web'
```

## 2. Environment file

`/home/zosma/.config/kosha-web.env`, mode `0600`, holding every key from the
spec's **Server** block. `KOSHA_GLOBAL_SETTINGS=/dev/null` matters: without it
the service user's pi settings leak in. Write this **before** the build (step 1
exports it). The DSN host is `100.98.23.124`, not `127.0.0.1`: the container's
5435 is published on the tailnet IP only. Read the password from the running
container (`docker inspect company-brain-db`) rather than typing it.

## 3. systemd user service

`~/.config/systemd/user/kosha-web.service`:

```ini
[Unit]
Description=kosha web
After=network-online.target

[Service]
WorkingDirectory=%h/code/kosha/web
EnvironmentFile=%h/.config/kosha-web.env
Environment=NODE_ENV=production
# devserver has no /usr/bin/npm (nvm install); ~/.zshenv puts nvm node on PATH
# for non-login shells, so run through zsh instead of hardcoding the nvm path.
ExecStart=/bin/zsh -c 'npm run start -- -H 127.0.0.1 -p 8791'
Restart=always

[Install]
WantedBy=default.target
```

The Better Auth tables (`user`, `session`, `account`, `verification`,
`deviceCode`) must exist first — task 6's `npx auth@1.7.30 migrate` run from
`web/` with the env loaded. Without them every request 500s with
`SCHEMA_MISMATCH`, and a running service caches the failed check: restart
`kosha-web` after migrating.

```bash
systemctl --user daemon-reload && systemctl --user enable --now kosha-web
loginctl enable-linger zosma
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8791/        # 200
```

## 4. Publish on the tailnet

```bash
tailscale serve --bg --https=8791 http://127.0.0.1:8791
tailscale serve status
```

Add the Google redirect URI
`https://devserver.tail3ff43a.ts.net:8791/api/auth/callback/google` in the
Cloud console, then set **both** `BETTER_AUTH_URL` and
`NEXT_PUBLIC_BETTER_AUTH_URL` to `https://devserver.tail3ff43a.ts.net:8791` in
the env file — the server reads the first, the client bundle inlines the second
at build time. If the env file already holds the final URL before the build
(step 1 does), no rebuild is needed; if you change `NEXT_PUBLIC_BETTER_AUTH_URL`
afterwards, rebuild (`npm run build -w web`), not just restart. Restart the
service after any other env change.

`npm run start` does not re-read `.env.local` in production; the systemd
`EnvironmentFile` is the only source. A missing `NEXT_PUBLIC_BETTER_AUTH_URL`
leaves the client posting to its own origin, which happens to be right here —
but it breaks if the tailnet name changes.

## 5. MCP server

Agents reach kosha at `/api/mcp`, authenticated by Better Auth as an OAuth 2.1
authorization server. `MCP_RESOURCE_URL` is optional and defaults to
`${BETTER_AUTH_URL}/api/mcp`; set it only if the public URL differs.

Adding the `jwt` and `mcp` plugins required a schema migration
(`npx -y auth@1.7.30 migrate --config ./src/lib/auth.ts -y` in `web/`
with the env loaded). Without it every auth request 500s with `SCHEMA_MISMATCH`,
and a running service caches that failure — restart after migrating.

Point agents at it with `pi mcp add kosha --url https://<host>/api/mcp`, then
`pi mcp login kosha`.

Client registration is open (`allowUnauthenticatedClientRegistration`): any host
on the tailnet can register a client, so the consent screen is the gate. Treat an
unexpected consent prompt as phishing.

`/.well-known/oauth-authorization-server/api/auth` is rewritten to the AS metadata Better
Auth serves under its own basePath, so a client that does RFC 8414 path insertion
finds it. The rewrite lives in `web/next.config.ts`. OIDC discovery
(`/.well-known/openid-configuration/api/auth`) is not proxied: MCP clients use RFC
8414, and Better Auth's own path still answers for anything that needs it.

Verify after deploy:

```bash
curl -si -X POST https://<host>/api/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' | head -5
```

Expected `401` with a `www-authenticate` header pointing at
`/.well-known/oauth-protected-resource/api/mcp`. A `200` here is a security
regression.

## 6. Phase-1 manual checklist

Walk through on the deployed instance:

- unknown Google account is refused (`disableSignUp`; the button comes back to
  `/` with the error, it does not create a row);
- a pre-created user signs in and lands on `/graph`;
- `/memories` opened while signed out returns to `/memories` after sign-in;
- `curl` to `/api/recall` without a token is `401` JSON, never a redirect;
- adding and removing a person on `/users` works, and removing yourself is
  refused;
- the graph renders and a supersede edge appears for a corrected memory.