# landing: the Fedora web app

A Next.js 16 App Router app (public site and signed-in workspace), kept separate from the API. It has its own
`package.json`, lockfile and TypeScript config. `turbopack.root` is pinned in `next.config.ts` because the
repository has two lockfiles.

```bash
cd landing
npm install
FEDORA_API_URL=http://127.0.0.1:8090 npm run dev     # http://localhost:3000
npm run build
```

## How it is wired

| Piece | Where | What it does |
| --- | --- | --- |
| Public catalog | `data/catalog.json` | Generated from `docs/release-evidence/aevum-registry-snapshot.json` and `@fedora/catalog` by `pnpm catalog:web` (root). `pnpm catalog:web:check` fails when it is stale. Public pages show the snapshot time. |
| Docs | `lib/docs.ts` | Reads `../docs` (or `FEDORA_DOCS_DIR`) at build and request time. `key-inventory.md` is excluded on purpose. |
| Sign-in | `app/api/session/*` | Wallet challenge, then the API token goes into an http-only, SameSite=Strict cookie. Page scripts never see it. |
| API proxy | `app/api/fedora/[...path]` | Forwards `/v1` and `/v2` calls with the cookie's token. Mutations need `x-fedora-client: web` and a same-origin `Origin`. Artifact downloads are forced to attachments. |
| Client calls | `lib/api.ts` | `api()` and `useApi()`: idempotency keys on every mutation, `Fedora-Org` per workspace, stale-while-error. |
| Wallet | `lib/wallet.ts`, `components/WalletProvider.tsx` | Privy: email login (creates an embedded wallet) or an external wallet (MetaMask, Coinbase, Rainbow, detected wallets, WalletConnect). Fedora's SIWE sign-in and signatures go through the chosen wallet's EIP-1193 provider. Refuses transactions with native value. |

Environment: `FEDORA_API_URL` (server only, default `http://127.0.0.1:8090`), `NEXT_PUBLIC_CHAIN_ID` (default
44005), `NEXT_PUBLIC_QDAY_EXPLORER`, `NEXT_PUBLIC_QDAY_RPC_URL` (needed for email wallets and to add the chain), `NEXT_PUBLIC_PRIVY_APP_ID` (required for sign-in),
`NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` (optional), `FEDORA_DOCS_DIR` (optional).

## Honesty rules this app follows

- No invented numbers. Metrics are counts from live API reads or from the dated registry snapshot.
- Sign-out revokes the API token (`POST /v1/auth/logout`) before clearing the cookie, and says so if it couldn't.
- Notifications, billing and support have no backend; those pages say that instead of showing an empty inbox.
- Every money surface carries the testnet notice.

## Before publishing

- `public/assets/hero-illustration-*.webp` are used by the hero (`app/globals.css`). Their origin isn't recorded,
  and this app began as a port of another company's marketing page. Confirm you have the right to use them or
  replace them.
- `public/assets/tokens/` and `public/assets/ethereum.png` are third-party logos that no page uses. Remove them.
- The legal pages are plain drafts, marked as not reviewed by counsel.
