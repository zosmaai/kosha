# Deploying kosha web

Deployment runs on devserver (`zosma@devserver`). These are Task 14's steps from
`docs/superpowers/plans/2026-12-13-kosha-web-phase-1-web-auth-api.md`; the
local parts (doc corrections, this file) are done, the remote steps remain.

## 1. Build

```bash
ssh zosma@devserver 'cd ~/code/pi-packages/kosha && npm ci && npm run build -w web'
```

## 2. Environment file

`/home/zosma/.config/kosha-web.env`, mode `0600`, holding every key from the
spec's **Server** block. `KOSHA_GLOBAL_SETTINGS=/dev/null` matters: without it
the service user's pi settings leak in.

## 3. systemd user service

`~/.config/systemd/user/kosha-web.service`:

```ini
[Unit]
Description=kosha web
After=network-online.target

[Service]
WorkingDirectory=%h/code/pi-packages/kosha/web
EnvironmentFile=%h/.config/kosha-web.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/npm run start -- -H 127.0.0.1 -p 8791
Restart=always

[Install]
WantedBy=default.target
```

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
at build time, so rebuild (`npm run build -w web`) after changing it, not just
restart. Restart the service after any other env change.

`npm run start` does not re-read `.env.local` in production; the systemd
`EnvironmentFile` is the only source. A missing `NEXT_PUBLIC_BETTER_AUTH_URL`
leaves the client posting to its own origin, which happens to be right here —
but it breaks if the tailnet name changes.

## 5. Phase-1 manual checklist

Walk through on the deployed instance:

- unknown Google account is refused (`disableSignUp`; the button comes back to
  `/` with the error, it does not create a row);
- a pre-created user signs in and lands on `/graph`;
- `/memories` opened while signed out returns to `/memories` after sign-in;
- `curl` to `/api/recall` without a token is `401` JSON, never a redirect;
- adding and removing a person on `/users` works, and removing yourself is
  refused;
- the graph renders and a supersede edge appears for a corrected memory.