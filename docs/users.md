---
title: Users
nav_order: 4
---


Every memory belongs to an **entity** — a human or an agent — and a person's
Google account is bound to exactly one entity. Adding a person is therefore
two facts: an email inside the allowed domain, and the entity name it writes as.

## Add a person

On the server, with the service env loaded
(`set -a; . ~/.config/kosha-web.env; set +a`):

```bash
npm run add-user -w web -- --email someone@your-company.com --name "Someone" --entity someone
```

Or use the dashboard **People** page (`/users`), which adds and removes the
same rows. Removing yourself is refused.

## Allowed domains

`KOSHA_ALLOWED_DOMAINS` (comma separated) is the Google sign-in gate; sign-up
is disabled, so an account outside the domains is refused and creates nothing.
A single domain also becomes the `hd` prompt claim.

## Agents

Agents do not sign in as themselves; a harness writes as the entity on the
signer's token. `KOSHA_AGENT_NAMES` (comma separated) lists the agent handles
the server recognises, so a backfill or upload can attribute work to an agent
entity. Session transcripts uploaded via the [connectors](connectors-runbook.md)
are distilled into that entity's memory.

## Check

After adding, the person signs in once in the browser
([connect](connect.md)) and their first `remember` call lands under the entity
name, not the email.