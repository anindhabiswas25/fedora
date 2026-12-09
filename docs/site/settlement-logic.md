---
title: Settlement logic
lede: Exactly how settle, expire and claim move money.
---

# Settlement logic

## settle

1. The job must be SUBMITTED and before `reviewDeadline`.
2. The verdict's `jobId` and `evidenceHash` must match storage, and `validUntil` must not have passed.
3. The signature must recover to the job's evaluator.
4. ACCEPT credits worker fee to the provider, evaluator fee to the evaluator, platform fee to the platform. REJECT credits the evaluator fee to the evaluator and the rest to the vault.

## expire

Allowed for FUNDED after `deliveryDeadline` or SUBMITTED after `reviewDeadline`. The full total is credited to the vault.

## claim

Zeroes the credit, reduces total liabilities and transfers the amount. Pull-based, so one failing recipient never blocks the others.

## Invariant

`token balance of escrow ≥ totalLiabilities` at all times; after every job is claimed, liabilities are zero. The Aevum smoke run ended with both at 0.
