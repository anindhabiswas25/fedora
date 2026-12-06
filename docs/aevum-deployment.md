# QDay Aevum testnet deployment (chain 44005)

Deployed and run on 2026-12-05 from commit `a1ea24c` (contract sources clean). Testnet tokens have no value;
the contracts are unaudited. Explorer: https://explorer-test.qday.info

## Contracts

| Contract | Address | Deploy tx | Block | Gas |
| --- | --- | --- | ---: | ---: |
| JobEscrow | [`0x9fbbAf8ED801b1A971fC1DC2E84Ba3CEE0e10F87`](https://explorer-test.qday.info/address/0x9fbbAf8ED801b1A971fC1DC2E84Ba3CEE0e10F87) (verified) | [`0xe59ca3a5…`](https://explorer-test.qday.info/tx/0xe59ca3a5ad7fbe176566609648b177c384eeab5ccd796e5ace0764328572d931) | 4,957,110 | 1,841,209 |
| VaultFactory | [`0x6C02D4d24b497685CF054f99c8AcFCC0F2A95A1A`](https://explorer-test.qday.info/address/0x6C02D4d24b497685CF054f99c8AcFCC0F2A95A1A) (verified) | [`0x30bbc22c…`](https://explorer-test.qday.info/tx/0x30bbc22c4ef1a8dd7dae31e7747594edb994885a71ce3041b9f48ecab49f9d25) | 4,957,112 | 2,267,459 |
| `JobEscrow.bindFactory` (once) | | [`0x8f399bc3…`](https://explorer-test.qday.info/tx/0x8f399bc385ec2f8d0e0879070a80832aa8248acbe10c5e25ea4c546c224b3fa2) | 4,957,116 | 49,297 |

Token: tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals). Deployer
`0x439E109D42f9a75a0d0f8C8D83B2e20DC42dbf8f`; platform fee recipient
`0x72A7b66020d7cC66CaB33d87AA0247997224A3D5`; evaluator `0x3f4bee78326316D28e0C532AA5B83E0A770E43Ed`.
The signed manifest is `contracts/deployments/44005/deployment.json` (+ `deployment.sig.json`, EIP-191 by
the deployer); it records runtime-code and ABI hashes for each contract.

## Runbook as run (docs/step-2-money-layer.md)

1. **Funding.** The faucet needs mainnet ETH, so a funded testnet wallet supplied by the operator sent gas
   to `deployer` (0.05 tQDAY, [`0x4784f589…`](https://explorer-test.qday.info/tx/0x4784f5899dd939e5bcc3bf10c3e95e1d156a90f604de59fb1b8192bb2801141e))
   and to `owner` (0.5 tQDAY, [`0x0b0e637b…`](https://explorer-test.qday.info/tx/0x0b0e637b7747c48c78a059448d044ad5de5e0e986bc3e75d526923c8a71b61f3);
   2 tUSD8, [`0x2ad40988…`](https://explorer-test.qday.info/tx/0x2ad40988af5c1fac3420d1a0795ad8d52024257cc13a62f7ff25d7b7b0fcc858)).
2. **Preflight with a real transfer** (`pnpm preflight --transfer`): passed; 0.01 tUSD8 owner → recipient,
   exact balance delta, [`0x007fd8dd…`](https://explorer-test.qday.info/tx/0x007fd8dd26ce9a19e751a1cd198e7aaeb07dabaf2d9e374599936b4becb3b5d2).
   Observed: ~1 s blocks; `finalized` ~4,450 blocks behind head (ADR-005); `eth_getLogs` capped at 1,000 blocks.
3. **Role gas** (`scripts/fund-roles.sh 0.05`): agent, provider, externalProvider, evaluator, keeper.
4. **Deploy and verify** (`pnpm contracts:deploy --broadcast --verify`): above; both verified on Blockscout.
5. **Smoke jobs** (`scripts/smoke-contracts.sh`), 0.02 tUSD8 each:

| Path | Result | Transactions |
| --- | --- | --- |
| accept | COMPLETED; provider 0.016, evaluator 0.0025, platform 0.0015 claimed | fund [`0x7fd1336a…`](https://explorer-test.qday.info/tx/0x7fd1336aeb5b4442b1797edbce49b88cfebcfad246e076e6bb3f90b8c3044779), submit [`0xd0287a68…`](https://explorer-test.qday.info/tx/0xd0287a680592555f68735b759cc94aeb67476bcedda1dbf7dc2f673ed0c0db97), settle [`0x8de42fd5…`](https://explorer-test.qday.info/tx/0x8de42fd5454c36f1dcf515b5eb06cf91ded03a1ceaf8a3566f5fbcc96061c574) |
| reject | REJECTED; evaluator 0.0025, 0.0175 refunded to the vault | fund [`0xd5240a84…`](https://explorer-test.qday.info/tx/0xd5240a84a70ce3332a6f56d03e2ddae97fc512cdd77519adad1577739cc82757), settle [`0xcf6abcdb…`](https://explorer-test.qday.info/tx/0xcf6abcdbc046b57d9d783f72b7e12bf4a11c77fabdb849ea8b151fb73bf98e3d) |
| fund-short + expire | EXPIRED after the 61 s deadline; full refund; liabilities 0 | fund [`0x61beac13…`](https://explorer-test.qday.info/tx/0x61beac13192c8bbbe44f8342dd3a77389aa722c24ce41253b6de475de58527f6), expire [`0x4e2b38b0…`](https://explorer-test.qday.info/tx/0x4e2b38b0c3a4fccd86f0cbec3559b0fef596cc452c4033b949a97ae9ce24845f), claim [`0x86a9d8e3…`](https://explorer-test.qday.info/tx/0x86a9d8e3ca1ac3159b0bdedf6ca9a7cd42a9de0d64115690eb18ca61c3663c52) |

After all three: escrow `totalLiabilities` 0 and escrow tUSD8 balance 0.

## The platform on Aevum

```bash
bash infra/aevum/prepare.sh                                        # keys and chain settings (.secrets/aevum)
docker compose -f compose.aevum.yaml up -d --wait                  # API on 127.0.0.1:8090
docker compose -f compose.aevum.yaml --profile live run --rm --use-aliases live
```

Every service runs as on the devnet, with Aevum settings: indexer at 3 confirmations from the deployment
block, no private targets for the evaluator, no development routes. Fees are a tenth of the defaults
(evaluator 0.025, platform 0.015; the provider's worker fee 0.16): 0.2 tUSD8 per job. The staging fixture
and, during a run, the provider's endpoint-proof server are published through Cloudflare quick tunnels
(temporary `*.trycloudflare.com` URLs that change on every restart).

### Live end-to-end run (2026-12-05, 535 s, exit 0)

| Step | Result |
| --- | --- |
| Register | provider wallet `0xC17B…cA75`; endpoint proof over the real HTTPS tunnel origin; signed manifest |
| Qualify | on the provider's own worker: valid deliveries 7/7, known defects 13/13, 0 false reports, refusals 4/4, repeated 5/5; passport `0xdc2559b5…`; ACTIVE |
| Mandate | vault `0xb84882e2…ddf1df` (existed; no createVault), approve, deposit 1 tUSD8, mandate `0x0ddebf98…` (0.2 per job, 1 total), setAllowed: each checked before signing |
| Paid job | job `0x6fc70b41…`: fund [`0x1d25b0ac…`](https://explorer-test.qday.info/tx/0x1d25b0ac035ec86e0fb362fcf32b39980d6e0632c861c070432d1b2486dcfde2), evidence [`0x33499301…`](https://explorer-test.qday.info/tx/0x334993016dbd19e0a628c35061660a499b5470f7042663c47b58263cd31ecfa7), settle [`0xd9a9854f…`](https://explorer-test.qday.info/tx/0xd9a9854f4b07a645f5730b20e191acc61562ae99a7d033a5f47a5b7684f72df5): **ACCEPT, DEFECT_FOUND**; provider 0.16, evaluator 0.025, platform 0.015 paid by the keeper |
| Refusals | agent asked 50 tUSD8: `BUDGET_EXCEEDED`, nothing funded; agent key `withdrawAvailable` on the vault: `NotOwner()` (estimation reverted; nothing sent) |
| Timeout | job `0x41fb8f14…` funded [`0xf88c5db6…`](https://explorer-test.qday.info/tx/0xf88c5db6d1681942b8409146ccf07ef48b2271c993926e8ca0f45dd44812c189), worker stopped; `expire` refused before the deadline; after it, EXPIRED and 0.2 tUSD8 refunded to the vault [`0x12b0d00f…`](https://explorer-test.qday.info/tx/0x12b0d00f9b56aa59349f1f5dd2626a1526024345f10402521bf0cabf5c013614) |

Observed on the live network and not on the devnet: the evaluator's first replay of the paid job abstained
(`ENVIRONMENT_DRIFT`, run 1) and the second accepted (run 2). The tunnel adds latency to a fixture case
that is timing-sensitive; abstaining rather than guessing is the designed behaviour, and the retry stayed
well inside the review window.

Found and fixed by the live run: a new quick-tunnel name is published to DNS a few seconds after the tunnel
reports it, and the host's resolver cached the early "not found" answer, so the endpoint proof failed. The
run now waits until public DNS has the name before using it. A registration whose state file was lost
could not resume (`STATE_CONFLICT`); the API's conflict now names the organization's existing provider
and `fedora register` reuses it.

### Redeploy to Step 16 code (2026-12-07)

Database backed up, image rebuilt, `up -d --wait`; migrations 0006–0011 applied with the data kept. The
escrow still reconciles with the database (0 discrepancies). Details:
`docs/release-evidence/step-16-release.md`.

### Testnet fund movement (2026-12-07)

The first-party reference provider's earned tUSD8 (1.396, from accepted test jobs) was recycled into the
test customer's vault so more live runs can be funded: provider → customer
`0x15d053238749d056f9ed4877358974369ae8f79b240e7deb0b17787a823dbf69`, customer approve
`0xaed77b5896e6784335c0040be004cd2b3b4e19e4fe34f31bc1d9c48ec5cde183`, vault `deposit`
`0xe6c56eac546f7ecf1de9c748807490aab66533fe8ed207ba194b82d6c7120500`. Vault
`0xb84882e2a0f6201296de347f0ee2fab140ddf1df`: 0.0425 → 1.4385 tUSD8. Both wallets are platform-held test
roles, so this is a transfer between our own test accounts, not provider revenue leaving the platform.

## Limits of this deployment

- Quick tunnels are temporary and run on this machine: the fixture URL changes on each restart, and a
  target approved with an old URL stops working. A standing deployment needs a fixed HTTPS host.
- The platform services run on one machine with Docker; there is no high availability.
- The funding wallet's key was shared in a chat session: treat it as exposed and testnet-only.
