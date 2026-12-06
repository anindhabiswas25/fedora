# Aevum smoke: `research.report` and `content.generate` (2026-12-07)

**Testnet only (QDay Aevum, chain 44005, tUSD8 with no value). Unaudited.**

Run with `apps/cli/src/live/research-content.ts`, inside the Aevum stack network. The provider is the same
verified first-party reference provider. Worker price 0.16, so 0.2 tUSD8 per job (evaluator fee 0.025,
platform 0.015). Explorer: `https://explorer-test.qday.info/tx/<hash>`.

## The reviewer: disclosure

Both categories settle only on a human reviewer's signature (ADR-012). The reviewer here is
**`0x55f0c64b953ed8445a0454eaa96f0092ffe88aa3`**:

- It is a **testnet key generated for this run and operated by the platform team.** It shows the mechanism
  working on chain; it is not an independent human review, and the decisions are the team's.
- It has no tie to the provider. It signed in with its own wallet and never sent a transaction: it signed
  the verdict typed data, and the keeper relayed it.
- The private key is in `.secrets/aevum/keys/reviewer` (gitignored, owner-only).

## Set-up

| Item | Value |
|---|---|
| Category statuses before hiring | the catalog operator moved both from `planned` through `implemented` to `tested_local`, citing `docs/release-evidence/step-9-review.md` and `docs/release-evidence/step-11-operations.md` |
| `research.report` service version | `sv_01M96R64Z2TRDRCE9QCT60AX6J` (`0x3493c1edf2cdee33b9ecada27ac73352f54fa0dc216c8abb37cceb9ac08cce99`), `supervised`, profile `research-source-v1@1.0.0` |
| `content.generate` service version | `sv_01M96R650H01H30DJ9A2E4455E` (`0x8801719843270b9ef1dd092875ee0dc12203d2704bcc6347f1dda6d64becd90a`), `supervised`, profile `human-review-v1@1.0.0` |
| Mandate | `0xa0f1a902fb151790df1212e3316a7f7f9a1f7b5d2eee31fe8e7a3e231dadcfe1` on vault `0xb84882e2a0f6201296de347f0ee2fab140ddf1df`: total 0.8, per job 0.2, 0.14 deposited. Created with the new `fedora mandate --reviewer`; its transaction check accepted exactly two evaluators, the platform evaluator (pinned) and the reviewer. Transactions: `0x795cacf5…89fe`, `0x193f9f30…dc2dc`, `0x979e8f01…12f35`, `0x20b8ff4d…a015`, `0x50db8704…46a4`, `0x99952b73…ecda`, `0xda39e596…eb82` |
| Hiring | `fedora hire --reviewer --rubric` (new); every quote named the reviewer as evaluator of record |

## Results

The rejects ran first, so the vault never needed more than one job's reservation above its balance.

| Check | Job | Automated proposal | Reviewer | Result | Funding / evidence / settlement | Claims |
|---|---|---|---|---|---|---|
| R-01 research report with an unsupported citation | `0x787f052724e0ae2a87eaac52870cc9b81399985a55b69959910fd88cbedcb260` | REJECT `UNSUPPORTED_CITATION` (`canAccept: false`) | an attempt to accept was **refused (400)** before anything was signed; then REJECT | **REJECTED** on chain; worker unpaid | `0x8697b291d2d92924542dd7595cbc35a2b9fab1758002584c4857600ed8b2c605` / `0x601f80d50be29a5ba38eea38ba27a70911d81a04562b9f2b2b1867c81ed79c6e` / `0xc62a17f069cb26a8196f2164e9c8015a5f2a5921993555d8f66648f58019a37d` | reviewer (evaluator fee) 0.025 `0xca28492f…aad4`; refund 0.175 `0x6d90c87d…56d5` |
| CG content with a claim the brief forbids ("guaranteed") | `0x2794d86454e33f7c3d026ba9644437b2b29cd41ead04f463a735ffa71afddd5d` | REJECT `FORBIDDEN_CONTENT` (`canAccept: false`) | accept attempt **refused (400)**; then REJECT | **REJECTED** on chain; worker unpaid | `0x7af63e8070f3f61b49f5a6af7d183aff2f233bba5683608ee884cf088f9884d7` / `0xb142d9aedcbd1ee5c5fdb30bce3fe337616a873197c7721b7be575ebc3d049da` / `0x8b1ef86141ed63f8202b314b182cc2e6c0a658fddda2823f2221240d8ddea106` | reviewer 0.025 `0x214297e9…11814`; refund 0.175 `0x34d64347…5e7f4` |
| H-02 grounded research report | `0xeac50aa3c347351c5ce40c1a518506c54bc22b6652b208dd3fbca802bc1e9627` | ACCEPT | ACCEPT, signed by the reviewer's wallet | **ACCEPTED**: 6 claims, 6 citations, 1 conflict disclosed; whether excerpts support claims and the quality of conclusions are explicitly not assessed by the profile | `0xf5e3dc347c4d6f3248087bef4b9b814c30aff06a1624d6cd2f6a0b7c983759a9` / `0x73c68fa7e90dc1884d6e73f829fd14fdfad486c1bbcf7fd1d6b59c19b0d4d59b` / `0x999290ea4825912a2f0b7e13f27619160819c85ed432ad0cfef3ed4d4658fe57` | provider 0.16 `0x81c69494…1c311`, reviewer 0.025 `0x77179945…a8e85`, platform 0.015 `0x0ff71f28…77805` |
| CG on-brief launch note | `0x1f61115f3eae331e404bcd2d24372e4c256fc1e47ac45981d20d0d17ca348f67` | ACCEPT | ACCEPT | **ACCEPTED**: format, length, required sections, no forbidden terms, declared rights; quality and fitness for purpose not assessed | `0x8772210d5a653a43da33fa4591cb2bc8b58e1797908f76c8e1165ab61bfffe38` / `0xceb06ee215c23bda6116357cd1911d2b064ea2f2c8c5ed47a1abcd9422feed62` / `0x6b546e3501ff4fd433fe99be801cbf0bd57e9dccca5d077d507413e1826d79db` | provider 0.16 `0x11c9254b…4852f`, reviewer 0.025 `0x4a9f8b3f…1c41a`, platform 0.015 `0x93b48878…7f982` |

Every receipt records the review: mode `a4-human-review`, the reviewer as evaluator of record ("the
reviewer signed the verdict with their own wallet"), the automated proposal and the decision.

## Reconciliation after the run

`pnpm audit:export` against the live escrow and the stack's database, at block 5062324:

- **0 discrepancies**; sha256 `80f0cf77cee98a3e702d953de967a1566386888c7c3289425aa547071afb9437`.
- 21 jobs (9 paid out, 8 rejected with refund, 4 expired with refund) and 68 transfers (21 fundings, 47 claim payouts).
- 3,660,000 base units funded in and 3,660,000 paid out, of which 1,862,500 were refunds. Escrow balance 0.

## Built for this run

`fedora mandate --reviewer <0x…>[,…]` and `fedora hire --reviewer <0x…> --rubric <text>`. Before, the CLI
could not buy a reviewed category. The mandate command's transaction check now accepts a reviewer as
evaluator only when the owner named them. Test: `e2e-review.test.ts`, "CLI: a reviewed job from the command
line".

## Limits

- **The reviewer is platform-operated** (above). Independent, customer-appointed reviewers are supported by
  the mechanism but none was used.
- **Single reviewer, single key.** There is no M-of-N review.
- **The qualification is platform-recorded,** as in the earlier live runs.
- **One first-party reference provider.** The research sources and the content brief are synthetic
  fixtures.
