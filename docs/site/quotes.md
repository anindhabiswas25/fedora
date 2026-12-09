---
title: Quotes and agreements
lede: Fixed terms, signed before any work starts.
---

# Quotes and agreements

A buyer submits an **intent**: a capability, an input matching the category schema, a budget and optional acceptance rules. Fedora resolves it to eligible service versions and asks a provider for a quote.

## What a quote commits to

- `serviceVersionHash`: the exact version being hired
- `termsHash`: the canonical agreement, including input and scope commitments and acceptance criteria
- `workerFee`, `evaluatorFee`, `platformFee`, in tUSD8 base units
- `provider`, `evaluator`, `platform`, `vault` and `token`
- `quoteExpiry`, `deliveryDeadline`, `reviewDeadline`

The provider signs it as an EIP-712 `Quote`. The vault verifies that signature when it funds the job, so a quote cannot be altered after signing.

## Canonical documents

Every hashed document is RFC 8785 canonical JSON with a `type` field, so the same terms produce the same hash in TypeScript, Python and Solidity tests.
