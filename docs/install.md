---
title: Install
nav_order: 2
---

Everything a new machine needs: get on the network, add the memory tools to your
harness, and (optionally) back up your session transcripts.

You need three things:

- the server URL — `https://<server>:8791`, where `<server>` is the MagicDNS name
  or tailnet IP of the machine running kosha web;
- a Google account inside `KOSHA_ALLOWED_DOMAINS` that an admin has added as a
  kosha user (the dashboard People page);
- access to the tailnet (next section).

## 1. Get on the network (tailscale)

Kosha serves the tailnet only; the database port (5435) is admin-only and never
exposed to clients.

```bash
curl -fsSL https://tailscale.com/install.sh | sh
tailscale up          # then approve the device in the tailnet admin console
```

Once your machine is on the tailnet, `https://<server>:8791` resolves and the
install steps below work as-is.

**Not on your tailnet?** A private tailnet can't be joined by strangers. Run
your own instance instead — the one-container Postgres + pgvector setup in
[setup.md §1](setup.md), then point `KOSHA_URL` / the MCP URLs at your box.

## 2. Memory tools (MCP)

All three harnesses speak OAuth to the same endpoint, `https://<server>:8791/api/mcp`.
Add the server, sign in once in the browser (Google account from the allowed
domain), and the four tools — `whoami`, `remember`, `recall`, `profile` — arrive.

**pi**

```bash
pi mcp add kosha --url https://<server>:8791/api/mcp
pi mcp login kosha
```

Headless: `pi mcp login kosha` prints a URL; open it anywhere, approve, paste the
redirected URL back.

**claude code**

```bash
claude mcp add --transport http kosha https://<server>:8791/api/mcp
```

Then `/mcp` inside a session (or `claude mcp login kosha`) → Authenticate. On a
headless machine the command prints the URL instead of opening a browser; paste
the full redirect URL back at the prompt.

**opencode**

```bash
opencode mcp add kosha --url https://<server>:8791/api/mcp   # --global for every project
```

Then `/mcps` (or `opencode mcp auth kosha`) → sign in. Over SSH, copy the
callback URL from the browser and paste it into the prompt.

Tokens are stored by each harness and refreshed automatically; sign out with
`pi mcp logout kosha`, `claude mcp logout kosha`, `opencode mcp logout kosha`.

## 3. Session connectors (optional backup)

Separate from the memory tools: these sync your agent transcripts to the server
so prior work seeds the brain. Ops detail: [connectors-runbook.md](connectors-runbook.md).

1. Get an upload token from the dashboard `/setup` page (Connect).
2. From a clone of this repo:

   ```bash
   KOSHA_URL=https://<server>:8791 KOSHA_UPLOAD_TOKEN=<token> bash connectors/install.sh
   ```

3. Per-harness adapters (the installer prints these lines too):
   - **pi:** `pi install <repo>/connectors/pi`
   - **claude code:** `claude plugin marketplace add zosmaai/kosha && claude plugin install kosha-sync`
   - **opencode:** `cp connectors/opencode/kosha-sync.ts ~/.config/opencode/plugin/kosha-sync.ts`

## 4. Check it works

Ask your agent: *"remember that the deploy window is Tuesday and Thursday"* and
then in a second session *"what is the deploy window?"* — `recall` should find
it. `whoami` confirms which entity you write as.