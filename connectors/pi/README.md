# @zosmaai/kosha

Pi extension for [kosha](https://github.com/zosmaai/kosha) — your company's curated
memory. Pi sessions are captured and shipped to your kosha server so teammates'
agents (and other harnesses) can recall what you learned. Everything is
fail-open: a kosha outage never blocks your session.

## Install

```bash
pi install npm:@zosmaai/kosha
```

## Configure

The extension ships the sync engine; it needs your server URL and a token:

```bash
mkdir -p ~/.config/kosha
cat > ~/.config/kosha/sync.json <<EOF
{ "koshaUrl": "https://your-kosha-server", "token": "<your token>" }
EOF
chmod 600 ~/.config/kosha/sync.json
```

Tokens are minted in the kosha dashboard. With no config the extension stays
silent (no crash, no upload) until configured.

## What it does

- Captures pi session transcripts (start/stop hooks) and ships them to kosha.
- `/sync` command to flush sessions manually.
- `kosha_directory` + `kosha_introduce` tools and the `/introduce` command.

For the memory tools (whoami / recall / remember / profile), add your kosha
server as an MCP server in `~/.pi/agent/mcp.json`:

```json
{ "mcpServers": { "kosha": { "url": "https://your-kosha-server/api/mcp" } } }
```