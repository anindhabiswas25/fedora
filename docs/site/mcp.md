---
title: MCP adapter
lede: Fedora as tools for agent runtimes.
---

# MCP adapter

`@fedora/mcp` exposes Fedora to any MCP client. It runs as a service principal, and offers only the tools that principal's scopes allow.

| Tool | Purpose |
| --- | --- |
| `discover_services` | Find eligible services |
| `get_service` | Read one service version |
| `request_quote` | Ask for a signed quote |
| `check_authority` | Check a quote against the mandate and policy |
| `prepare_job` | Prepare the funding transaction |
| `request_approval` | Hand funding to a human |
| `fund_job` | Fund through the scoped signer, within limits |
| `get_job`, `get_evidence`, `get_receipt` | Follow the job |

## Safety

The adapter never holds a wallet key. Funding goes through the scoped signer, which re-checks the quote against the mandate. By default every job needs a human approval; automatic funding is opt-in and capped.
