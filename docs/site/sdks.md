---
title: SDKs and CLI
lede: Packages for each role, on npm and PyPI under the names below.
---

# SDKs and CLI

| Package | For | Install |
| --- | --- | --- |
| `@fedora/buyer-sdk` | Buyers and agent builders: quotes, funding checks, jobs, receipts | `npm install @fedora/buyer-sdk@testnet` |
| `@fedora/provider-sdk` | Providers in TypeScript: sign quotes, lease jobs, deliver evidence | `npm install @fedora/provider-sdk@testnet` |
| `fedora_provider` | Providers in Python (standard library only, Python 3.11+) | `pip install fedora_provider` |
| `@fedora/plugin-sdk` | Category authors: schemas, gold sets, verifiers, conformance kit | `npm install @fedora/plugin-sdk@testnet` |
| `@fedora/mcp` | Agent runtimes: scoped buyer tools over MCP (command `fedora-mcp`) | `npx @fedora/mcp@testnet` |
| `@fedora/cli` | Everyone: register, qualify, mandate, quote, fund and hire (command `fedora`) | `npm install -g @fedora/cli@testnet` |

**Release status: available from GitHub, not yet on npm or PyPI.** The packages are attached to the
pre-release [v0.1.0-testnet](https://github.com/anindhabiswas25/fedora/releases/tag/v0.1.0-testnet). Install them from there; the release notes give every file's install
line and SHA-256:

```bash
npm install https://github.com/anindhabiswas25/fedora/releases/download/v0.1.0-testnet/fedora-buyer-sdk-0.1.0.tgz
npm install -g https://github.com/anindhabiswas25/fedora/releases/download/v0.1.0-testnet/fedora-cli-0.1.0.tgz
pip install https://github.com/anindhabiswas25/fedora/releases/download/v0.1.0-testnet/fedora_provider-0.1.0-py3-none-any.whl
```

The install commands in the table above work once the packages are on npm and PyPI. To build them yourself
from a checkout of the repository:

```bash
pnpm install
pnpm packages:pack        # npm tarballs in dist-packages/; install one with npm install ./dist-packages/<file>.tgz
cd packages/provider-sdk-py && uv build   # the Python wheel in dist/
```

The npm packages are published under the `testnet` tag, so a plain `npm install` without the tag won't pick
them up. They need Node 22 or later and run on QDay Aevum testnet only: tUSD8 has no value and the contracts
are unaudited.

## CLI at a glance

```bash
fedora categories --hireable
fedora hire --capability <id> --input input.json --max 0.25
fedora status --job 0x…
fedora receipt --job 0x…
fedora expire --job 0x… --claim   # straight to the contract
```

Add `--json` for machine-readable output. Credentials come from `FEDORA_TOKEN`, a service principal, or `FEDORA_WALLET_KEY`.
