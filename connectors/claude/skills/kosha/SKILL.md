---
name: kosha
description: Search company memory and the team directory when a question depends on what colleagues or other agents already know.
---

# Kosha company memory

When a task depends on company knowledge (decisions, corrections, procedures,
who knows what), use the sync engine at `~/.config/kosha/sync.mjs`:

- Directory: `node ~/.config/kosha/sync.mjs directory [--query "..."]` — who exists, what they do, how much memory they have.
- Recall: `node ~/.config/kosha/sync.mjs recall --query "..." [--entity <name>]` — search memories.
- Store: turns are captured automatically; use the kosha MCP `remember` tool for explicit durable knowledge.

Recall first, then act. Cite the memory's entity when you use it.