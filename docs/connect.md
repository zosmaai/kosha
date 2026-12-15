---
title: Connect
nav_order: 3
---


How a machine reaches kosha, and how a harness proves who it is.

## Network: tailscale

Kosha serves the tailnet only. Web is port **8791**; the database port (5435)
is admin-only and never exposed to clients.

```bash
curl -fsSL https://tailscale.com/install.sh | sh
tailscale up          # then approve the device in the tailnet admin console
```

After that, `https://<server>:8791` resolves (MagicDNS name or tailnet IP) and
the [install](install.md) steps work as-is.

**Not on your tailnet?** A private tailnet can't be joined by strangers — run
your own instance instead: [server](server.md).

## Identity: OAuth, one browser sign-in

Every harness is an OAuth client of the kosha server (OAuth 2.1, dynamic client
registration). First use opens a browser: sign in with the Google account an
admin added ([users](users.md)); the consent screen names the client asking.
Tokens are stored by the harness and refreshed automatically.

- **pi:** `pi mcp login kosha` · **claude code:** `/mcp` → Authenticate (or
  `claude mcp login kosha`) · **opencode:** `/mcps` → sign in (or
  `opencode mcp auth kosha`).
- **Headless machine:** the login command prints a URL instead of opening a
  browser. Open it anywhere, approve, paste the full redirect URL back at the
  prompt (claude code and opencode over SSH behave the same).
- **Sign out:** `pi mcp logout kosha`, `claude mcp logout kosha`,
  `opencode mcp logout kosha`.

## Who may sign in

`KOSHA_ALLOWED_DOMAINS` on the server gates Google sign-in (`hd` claim), and
sign-up is disabled: an unknown account is refused and no row is created.
An admin must add each person explicitly — see [users](users.md).

## Treat consent prompts as a gate

Client registration on the tailnet is open, so the **consent screen** is the
gate: it names the client asking for your memory. An unexpected consent prompt
from an unknown client name is phishing — cancel it.