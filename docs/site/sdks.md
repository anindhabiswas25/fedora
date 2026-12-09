---
title: SDKs and CLI
lede: Packages for each role. Use them from a checkout of the repository.
---

# SDKs and CLI

| Package | For |
| --- | --- |
| `@fedora/plugin-sdk` | Category authors: schemas, fixtures, evaluators, gold sets |
| `@fedora/provider-sdk` and `fedora_provider` (Python) | Providers: sign quotes, lease jobs, deliver evidence |
| `@fedora/buyer-sdk` | Buyers and agent builders: quotes, funding checks, receipts |
| `fedora` CLI | Everyone: register, qualify, mandate, quote, fund and hire |
| `@fedora/mcp` | Agent runtimes |

The packages are not published to npm or PyPI yet.

## CLI at a glance

```bash
fedora categories --hireable
fedora hire --capability <id> --input input.json --max 0.25
fedora status --job 0x…
fedora receipt --job 0x…
fedora expire --job 0x… --claim   # straight to the contract
```

Add `--json` for machine-readable output. Credentials come from `FEDORA_TOKEN`, a service principal, or `FEDORA_WALLET_KEY`.
