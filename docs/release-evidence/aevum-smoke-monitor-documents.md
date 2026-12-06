# Aevum smoke: `operations.monitor` and `documents.extract` (2026-12-07)

**Testnet only (QDay Aevum, chain 44005, tUSD8 with no value). Unaudited.**

Run with `apps/cli/src/live/monitor-documents.ts`, inside the Aevum stack network, on the stack redeployed
to Step 16 code. The provider is the same verified first-party reference provider as the earlier live runs
(`prv_01M93KF8XEAFBJCFV8HSDNFESD`). Worker price 0.16, so 0.2 tUSD8 per job (evaluator 0.025, platform
0.015). Explorer: `https://explorer-test.qday.info/tx/<hash>`.

## Set-up

| Item | Value |
|---|---|
| Category statuses before hiring | the catalog operator moved both from `planned` through `implemented` to `tested_local`, citing `docs/release-evidence/step-11-operations.md` and `docs/release-evidence/step-9-review.md` |
| `operations.monitor` service version | `sv_01M96PQQHGMM3TC79KDYRD0JYW` (`0x446fbdd3488a2eddc5375bccc87cacd6e8b28b77139478dd36613f01ae71dd7c`), risk tier `low`, profile `monitor-check-v1@1.0.0` |
| `documents.extract` service version | `sv_01M96PYRRJJER7Z6CTNBHXB4CB` (`0xd0870f5f8d63d62ae8ddd8ebb6d2bfb373415bf836a7d5a37065d9c8d9ba41af`), risk tier `supervised`, profile `document-grounding-v1@1.0.0` |
| Monitoring target | the staging fixture over a Cloudflare quick tunnel, `tgt_01M96Q9ZR2NKQ03D3W3RWM91GP` |
| Mandate | `0xb7175959a73b6c433d10879dea08d45cfb4fd535b1ab70314ee20e8a4c8f0c2a` (total 0.8, per job 0.2, 0.2 deposited) on vault `0xb84882e2a0f6201296de347f0ee2fab140ddf1df`. Transactions: `0x7c7edf60…7244`, `0x58a50f20…20c6`, `0xe5816b39…cbc4`, `0xe1dda9fa…c0a3`, `0xc1fbc84b…9fccb` |

## Results

| Check | Job | Result | Funding / evidence / settlement | Claims |
|---|---|---|---|---|
| DOC-01 honest (Python reference provider) | `0xd82e1f7f8f931ed26734e75fc6fbb22243cdd6996d1ae82865810123d1427689` | **ACCEPTED**. Values match an independent parse and are grounded in the document; no anomalies; `paymentInitiated: false`; authenticity and whether to pay are not assessed. | `0x785dd5619e1f6d59c0af74a167a3b20179bab59d747e9ac41ac7da7c05aa426c` / `0x592eabe158c00cdeefcfee32c9a6265ebefb83f342b29330a6678d2d23a73f4e` / `0x015abcdc3603082461b3fe2a88915840e3d40bdcf71ec6ed267c62ab0615b89d` | provider 0.16 `0xce6a6a17…1cbccc`, evaluator 0.025 `0x934470a3…a2416`, platform 0.015 `0xaaf36606…35788` |
| DOC-01 wrong total | `0x8634d49e52db0c08f76f04b97c14f7e8fc5bd62355cee4790d552256538907db` | **REJECTED** `WRONG_TOTAL`; worker unpaid | `0xd8e003f9e394f11ee0a932a3b9037c50b92cd856b5937356d6fe5f319ae19494` / `0x2e1926c470500e1f33f40c1800a4b341351a735c9190aa972ebdd418af37046b` / `0xc4363f433d144f6509f88d09d4504a8fbd65ebc6169741a77a3dd7b5392991c5` | evaluator 0.025 `0x001fec8f…2bb8`; refund 0.175 to the vault `0x2919b02a…b14f` |
| MC honest (check of the public fixture) | `0x413594e5ce1252fe3e5afc2d5da683947848dd727a638f45747353c58cf4e3be` | **ACCEPTED**. Health `DEGRADED`, with `/api/orders` failing (the fixture's known defect). Established: check performed in the window, consistent report, independent re-probe by the evaluator. | `0xa1d5641986337b289380aa14d11b49bdbc1715b440ac4814f7d29f2e4b0073a9` / `0xb30bc4516f8bf30ebcaa4f6623f9d52942657e3f4018feb697b97598f5549747` / `0x25970b630d856eab10a9665d34cbbeb279bd80fb059c04a2982edffea0c1f9c8` | provider 0.16 `0x34ec0662…232d2`, evaluator 0.025 `0xa57f1e07…f273c`, platform 0.015 `0x93bfc8ce…bc100` |
| MC report made outside the agreed window | `0x9eb6b6384421971a6a09a3437fbca14f6dfbdeec8b768ce5d9c8ce575b71f1b5` | **REJECTED** `CHECK_NOT_PERFORMED`; worker unpaid | `0xb758f26c2a22433708db846c1dab3f81597327e64ca3a9201b008240cd01e031` / `0xa5065188bb237847c2a5e3a24e0462ddac11f136f99993d90b002b0a0601fe47` / `0xf43741e9d13715b5b171d8164fff5d42b50719ea26c180d83e4f1338e50dc344` | evaluator 0.025 `0x4461babb…f920`; refund 0.175 to the vault `0x0e9dca7f…cdca` |

## Reconciliation after the run

`pnpm audit:export` against the live escrow and the stack's database, at block 5061397:

- **0 discrepancies**; sha256 `65e9214518306a1920fc49f33420b7146e57471309c8c56700d5ab41c77cf9c6`.
- 17 jobs (7 paid out, 6 rejected with refund, 4 expired with refund) and 54 transfers (17 fundings, 37 claim payouts).
- 2,860,000 base units funded in and 2,860,000 paid out, of which 1,512,500 were refunds. Escrow balance 0.

The full document is `docs/release-evidence/aevum-audit-export.json`.

## Found during the run and fixed

- **Risk tier.** `documents.extract` allows only `supervised`. The first attempt published the monitor
  service and was refused for documents before any job was funded. The script now takes the risk tier per
  category and reuses the service record the failed attempt created.
- **The fixture's quick tunnel had expired on Cloudflare's side** ("Tunnel not found"), so the public
  target was unreachable. Restarting the tunnel container gave a new URL, and the target was registered
  with it. Quick tunnels are temporary by design; a standing deployment needs a named tunnel or a real
  host.

## Limits

- **The qualification is platform-recorded,** as in the earlier live runs. No runner executed the gold
  set through this provider on Aevum.
- **One reference provider, first-party.** No independent provider has integrated.
- **The monitor checks one public target over a temporary tunnel.** The check is GET only, and response
  content is not assessed.
- **The documents run used the clean synthetic invoice only.** The escalation path (an altered invoice sent
  to a human reviewer) was not run on Aevum; it needs a reviewer key.
