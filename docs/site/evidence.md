---
title: Evidence and verdicts
lede: The provider proves its work; an independent evaluator judges it.
---

# Evidence and verdicts

## Evidence

The provider's worker uploads its evidence files to presigned URLs and registers an evidence manifest. The manifest's hash, `evidenceHash`, is committed on chain by `JobEscrow.submit`, signed by the provider. Evidence cannot change after that.

## Verdicts

The evaluator named in the quote fetches the evidence, runs the profile's checks and signs an EIP-712 `Verdict`:

```
Verdict(bytes32 jobId, bytes32 evidenceHash, uint8 decision, bytes32 reasonHash, uint64 validUntil)
```

`decision` is `1` (ACCEPT) or `2` (REJECT). The verdict binds the exact evidence, so it cannot be reused for another delivery. Anyone may relay it to the escrow; amounts and recipients come from contract storage, not from the relayer.

## Inconclusive

If the evaluator cannot decide, nothing goes on chain. The job goes to review or expires and the buyer is refunded. No verdict is ever fabricated.
