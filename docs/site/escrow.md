---
title: Escrow and settlement
lede: Money moves from vault to escrow to claims, and nowhere else.
---

# Escrow and settlement

When the vault funds a job, it transfers exactly the quote's total to `JobEscrow`, which records the job as **FUNDED**. From there only three outcomes exist:

| Outcome | Worker fee | Evaluator fee | Platform fee |
| --- | --- | --- | --- |
| ACCEPT | Provider | Evaluator | Platform |
| REJECT | Refunded to vault | Evaluator | Refunded to vault |
| EXPIRED | Refunded to vault | Refunded to vault | Refunded to vault |

## Claims

Settlement only credits balances. Each beneficiary (or anyone on its behalf) calls `claim(jobId, beneficiary)` to transfer its share. A failed transfer leaves the credit claimable and does not block anyone else.

## Guarantees

- The escrow holds at least its total liabilities.
- A job settles at most once.
- `expire` and `claim` are permissionless, so funds are recoverable even if the Fedora API is offline.
