---
title: MCP adapter
lede: Fedora as tools for agent runtimes.
---

# MCP adapter

`@fedora/mcp` exposes Fedora to any MCP client. It runs as a service principal, and offers only the tools that principal's scopes allow.

| Tool | Purpose | Needs scope |
| --- | --- | --- |
| `discover_services` | Find eligible services | `quotes:read` |
| `get_service` | Read one service version | `quotes:read` |
| `request_quote` | Ask for a signed quote | `quotes:create` |
| `check_authority` | Check a quote against the mandate and policy | `quotes:read` |
| `prepare_job` | Prepare the funding transaction, unsigned | `jobs:prepare` |
| `request_approval` | Hand funding to a human: returns an approval package and approves nothing | `quotes:read` |
| `get_job`, `get_evidence`, `get_receipt` | Follow the job | `jobs:read` |

## Run it

```bash
FEDORA_API=https://api.example \
FEDORA_PRINCIPAL_ID=prn_… FEDORA_CLIENT_SECRET=… \
npx @fedora/mcp@testnet
```

The command is `fedora-mcp` and speaks MCP over stdio. Create the principal with only the scopes the agent
needs (`fedora principal --name my-agent --scopes quotes:read,quotes:create,jobs:read`). `FEDORA_TOKEN`
works instead of a principal, but a wallet session carries no scopes, so the server then offers no tools.
To embed the server in your own process, use `createFedoraMcpServer` from the package.

Until it's on npm, run it from the GitHub release: `npx https://github.com/anindhabiswas25/fedora/releases/download/v0.1.0-testnet/fedora-mcp-0.1.0.tgz` (see [SDKs and CLI](/docs/sdks)).

## Safety

The adapter never holds a wallet key and has no tool that moves money. There is no `fund_job`, `execute_transaction`, shell or arbitrary fetch tool. `prepare_job` returns an unsigned transaction that only the mandate's own agent wallet can send, and the vault contract enforces the mandate's caps and approved services when it does. Funding is always a separate, signed step outside the agent.
