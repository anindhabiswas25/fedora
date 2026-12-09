# Aevum: the web app and the agent money flow, end to end (2026-12-10)

**Testnet only (QDay Aevum, chain 44005, tUSD8 with no value). Unaudited.** Explorer:
`https://explorer-test.qday.info/tx/<hash>`.

The web app (`landing/`) has now run the whole buyer journey against the live Aevum stack in a real browser.
Every chain transaction was sent from the browser to the testnet. The agent (CLI) path was run again on the
same stack. Both jobs settled and reconcile with the escrow. This closes the "no browser-wallet end-to-end
run" limitation in `web-app.md`.

## Set-up

| Item | Value |
|---|---|
| Backend | Aevum stack recreated from the current `fedora:devnet` image; `0012_list_indexes.sql` applied with the data kept (database backed up first to `.secrets/aevum-backups/`). `POST /v1/auth/logout` and the list routes are live. |
| Web app | `next build` + `next start`, with `FEDORA_API_URL` set to the Aevum API, `NEXT_PUBLIC_CHAIN_ID=44005`, and the Aevum RPC. Before this run, `landing/.env.local` pointed at the local devnet (31337). |
| Browser | Headless Chrome driven by Playwright. Sign-in went through the Privy modal with an injected EIP-6963/EIP-1193 test wallet. That wallet signs in Node with a **fresh testnet key generated for this run**, sends real transactions to Aevum and refuses native value. |
| Buyer wallet | `0xe69dB086CB19eE28518F45E77179864d2e5F2064`. Funded by the operator's funder wallet: 0.05 tQDAY `0x83a9ba9a6cbcbd809eddbff9ae4de3a537257a670e51eb8c1ff1b4abf05a09e1` and 0.25 tUSD8 `0x9f7f3fa01a77d9bf9e73686f4e21cd987f42cdaf7c3fa42bb3a9c7beca63a65d`. |
| Provider | The first-party reference compute.batch provider, kept online by the new `apps/cli/src/live/provider-daemon.ts`. Each round runs the Python reference provider once (sign pending quotes, deliver at most one funded job), then sends the `submit` transaction from the provider key after checking it goes to the escrow. Service version `sv_01M95JTTP3DBZNB7WJWQKCS704` (`0x7825e7ac…f0a`). |

## Web app run (human buyer)

| Step (UX PRD page) | Result | Transactions |
|---|---|---|
| A01 sign in | Privy wallet connect, then Fedora's SIWE challenge signed. The session is an http-only cookie. | none (signatures only) |
| A02 onboarding | "Buy services" workspace `org_01M9ECQ3NBPEB84K265QN0GDSD` created | none |
| B15 new mandate | Per job 0.2, per day 0.4, total 0.4, deposit 0.2. The page prepared 5 transactions, all sent from the browser wallet in order. The mandate read back **Active** from chain: `mdt_01M9ECRF357GA48TYR4Y34GEQH` / `0x0bdd8f0e04fab98cd4f6121e73e3e711ba8cc41f297c18bf7bd3b29ee3778544`, vault `0xcc72e64c93492cf493061303fa9bac6a45ed3312` | createVault `0x36b0c7f8ee19e1134502f0b0d655e881d32497a38202c68d875d84e32cdc9614`, approve `0xe642ba25d30e9eaab2f445af11d51d53893595ab72ce4088f268a07557bdbb62`, deposit `0xb7be0a5e45bf1447586cd47b5766322169e64e7671d8a606171330e5c7029983`, createMandate `0x0efa893463a661c46535799e5e36e54024d36cfa5ff317a36c66355a54c9c878`, setAllowed `0xe0c308e20e2c1f5972a21613cf2c79a4ce81f14105dafc8280a6fc91d21cb0a4` |
| B02 request | compute.batch / compute.aggregate, sales-by-region dataset entered as JSON, max 0.2. Eligibility check, then a fixed quote `quote_01M9ECVR09FA6AB99GW8JD9TH1`. | none |
| B03/B04 quote and fund | The provider signed within seconds. The buyer read the terms, ticked the box, prepared the transaction, and `fundJob` was sent from the browser wallet. | fund `0xac7a8ac945bedefc605686f9c325f7e750ebe46399357fc960f9b923a92636f1` |
| Delivery and verdict | Delivered by the provider daemon; the evaluator reproduced it: **ACCEPT, DELIVERED** (8 input rows, 6 outputs) | evidence `0x4c1bbe9277ae2d6fb9c22e6fce05bff9ecb88f81e52fa681181bfddf70fb6674`, settlement `0x0f866de8066a83cf022300be7fa08257be9a6d77cb904fe2dc52c3cf9196fb0c` |
| Payouts | All claimed by the keeper about 30 s after funding: provider 0.16, evaluator 0.025, platform 0.015 | `0x96340e9ad0851f65ac31f6d47d8c1f362515cb38c8e350cc6a21fca3cd202600`, `0x5f095234b6237094d7ec6e0e67833c9063075703701656435225e654fb94e145`, `0x9b495bb7859c8a53ce9b54fe86cd2fb732447f163e52053f5f736703405db671` |
| B06/B07/B08 job, evidence, receipt | All tabs rendered; `results.json` listed with its sha256; receipt complete | job `0xbf414cb180b8c031b8dd7ef71226b55505b884f349964cfb8ab7766444580df5` |
| B11 wallet | The mandate is listed by the new `GET /v1/mandates` | none |
| Sign-out | `/v1/me` 200 before and 401 after. The old cookie replayed afterwards also got **401**, so the token is revoked on the server. | none |

**Page sweep.** All 45 public and workspace routes were loaded while signed in. None crashed, none showed a
"couldn't load" block, and none returned a 4xx or 5xx (after the two fixes below).

## Agent run (CLI, service principal)

The test customer's existing vault `0xb84882e2…ddf1df` was used. `fedora mandate` gave the agent key a new
mandate `0x6ed492d1c3b5bb5e648b19d9dbae0a47b27999eafcb00baae20f5884c48e8e41` (total 0.4, per job 0.2, no
deposit), with transactions `0x722ab06c1992079df815c68b5608c68f6bc1e5137f96691919403126d817e526` and
`0x03ff2d57b1d86490ed8ba2424ae87956dcff275ae59a003fe6b212855a864f3a`. Then `fedora hire` and `fedora fund`:

| Job | Result | Funding / evidence / settlement | Claims |
|---|---|---|---|
| `0xa0fbb28cc70dbabae8aefce747e96893613c817b2bbeb344fefe906a956d2f60` | **COMPLETED, ACCEPT, DELIVERED**, about 70 s from fund to the last claim | `0x8c4b2ea780ae93dd1707a8ff481878bae058be021681bb8df86a134fa4f179bf` / `0x21c0d505b6258898049f938026e7c01c11729ecc12eef3a50ebd4463d3744c91` / `0x2906ccb0bb222d7b688e226f1ea7eb1f9f52c1d7064db9a444811ce6085bb85b` | provider 0.16 `0x066aab834deec24ae5cc1361e2aaf1dfbac59d2e45534339146765768a8551a2`, evaluator 0.025 `0x3e39ba83b1418b91c5bdc877a0c863120f97661729c43c03df006defc3cdd332`, platform 0.015 `0xc847f6237e2570a76b82585487895fdf1e7a287ebacd6d1787e24c2c3bc0f1bf` |

A second `hire` with `--max 5` was **not** refused. That is correct, not a bug: `--max` is the buyer's
ceiling, and the provider's quote was 0.2, inside the per-job cap. The quote was never funded and expires.
Refusal of a price above the cap was shown in the 2026-12-05 run (`BUDGET_EXCEEDED`).

## Reconciliation

`audit-export` was run inside the indexer container (read-only) at block 5,315,611:

- **0 discrepancies**; sha256 `5e0688dcaef972ae6e8ab6418b723551a6e8a193b6e30e5566195946acd722c2`.
- 23 jobs and 76 transfers, up from 21 jobs and 68 transfers in the last report.

## Fixed during the run

- **The receipt page (B08) crashed.** The Commitments table passed `profile` (an object) and the plain-text
  `categoryId` and `capability` to the hash component. The page now shows `id@version` plus the hash, and
  shows plain values as text. `Receipt.commitments` is typed to match.
- **The Studio pages showed a wrong permission error.** In a customer workspace, `studio/quotes` and
  `studio/services` displayed "your role doesn't include it" (a 403), even to the workspace owner. A Studio
  layout now shows "Studio is for provider workspaces" for every Studio page, as the Studio home already did.

## For the demo

- **The quote validity is 2 minutes.** The buyer has that long, after the provider signs, to read the terms
  and send the funding. Plan the take, or lengthen the validity for the shoot.
- **Service lists show the worker price (0.160).** The total the buyer pays (0.200) appears only on the quote
  page.
- **Every reference service is named "Reference API worker",** whatever its category.
- **Providers must be online.** Only compute.batch has an always-on provider (the daemon). Other categories
  need their live runners. Start the daemon with:
  `docker run -d --name fedora-aevum-provider-daemon --network fedora-aevum_default -v "$PWD/.secrets/aevum:/app/.secrets/aevum" -e FEDORA_API_URL=http://api:8080 --entrypoint node fedora:devnet apps/cli/src/live/provider-daemon.ts`.
  The image needs a rebuild first so it contains the daemon; this run mounted the file.
- **A real person's wallet must be on Aevum.** Privy email wallets work through `NEXT_PUBLIC_QDAY_RPC_URL`. A
  browser extension wallet must be able to add chain 44005. Each needs tQDAY for gas and tUSD8 to deposit.

## Limits and trust assumptions

- **The browser wallet was a test harness, not an extension wallet.** It answered the same EIP-1193 calls a
  wallet does, but no person approved anything in a wallet UI. Privy's own modal and its signature were real.
- **The provider, the evaluator and the keeper are platform-operated,** as in the earlier runs.
- **The web app runs on this machine,** on `localhost:3000`. It is not deployed.

## Commands run

| Command | Result |
|---|---|
| `pg_dump` of the Aevum database | backup written to `.secrets/aevum-backups/` |
| `docker compose -f compose.aevum.yaml up -d --wait --no-build` | all services healthy; `applied: 0012_list_indexes.sql` |
| `cd landing && npx tsc --noEmit -p . && npm run build` | clean; build exit 0 |
| Playwright journey and the 45-route sweep | as above |
| `docker run … agent run` (CLI mandate, hire, fund) | exit 0; the job above |
| `audit-export` against live Aevum | exit 0, 0 discrepancies |
| `pnpm typecheck`; `biome check` on the daemon | clean (the daemon has the same lint warnings as the other live runners) |

The local devnet stack (`fedora-devnet-*`, chain 31337) was stopped. Its volumes were kept.

## Next unblocked step

1. Rebuild the image so it contains `provider-daemon.ts`, then run the daemon as a service in
   `compose.aevum.yaml` (live profile).
2. Record the demo with a real wallet: a Privy email wallet or an extension wallet on Aevum.
