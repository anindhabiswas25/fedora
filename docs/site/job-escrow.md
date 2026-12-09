---
title: JobEscrow
lede: Fixed-fee jobs from funding to payout.
---

# JobEscrow

## Functions

| Function | Caller | What it does |
| --- | --- | --- |
| `createFunded(quote)` | A registered vault | Records a FUNDED job and receives the total |
| `submit(jobId, evidenceHash)` | The provider | Commits evidence; job becomes SUBMITTED |
| `settle(jobId, verdict, sig)` | Anyone | Applies the evaluator's signed verdict |
| `expire(jobId)` | Anyone | Full refund after a missed deadline |
| `claim(jobId, beneficiary)` | Anyone | Pays out one beneficiary's credit |
| `getJob(jobId)` | View | The stored job |

## Events

`EvidenceSubmitted`, `JobFinalized` (with the final status and reason hash) and `ClaimPaid`.

## Aevum

`0x9fbbAf8ED801b1A971fC1DC2E84Ba3CEE0e10F87`, verified. Bound once to its `VaultFactory` so only genuine vaults can create jobs.
