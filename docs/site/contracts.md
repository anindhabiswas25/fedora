---
title: Contracts overview
lede: Four small contracts. No admin, no proxy, no sweep.
---

# Contracts overview

| Contract | Role |
| --- | --- |
| [FedoraVault](/docs/fedora-vault) | Holds a buyer's funds; enforces mandates; funds jobs |
| [JobEscrow](/docs/job-escrow) | Fixed-fee jobs: evidence, verdict, payouts, expiry |
| [DisputeEscrow](/docs/dispute-escrow) | Like JobEscrow, with a challenge window and an arbitrator |
| VaultFactory | Creates one vault per owner at a predictable address and records which vaults are genuine |

## Design rules

- No owner or admin role over customer funds, and no pause or upgrade.
- Caps count gross reservations.
- Payouts are pull-based and permissionless.
- A new financial mode is a new, separately deployed contract; existing jobs never migrate.

Solidity 0.8.37, built and tested with Foundry. The Aevum deployments are verified on the explorer and **unaudited**.
