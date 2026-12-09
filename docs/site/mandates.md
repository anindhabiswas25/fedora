---
title: Vaults and mandates
lede: Your funds stay in your vault until a job is funded within your rules.
---

# Vaults and mandates

## Vaults

Each owner has one `FedoraVault`, created deterministically by `VaultFactory`. Only the owner can deposit and withdraw the available balance. The vault holds no admin role and cannot be upgraded.

## Mandates

A mandate lets an agent (or a teammate's key) fund jobs within limits:

| Field | Effect |
| --- | --- |
| `agent` | The address allowed to call `fundJob` besides the owner |
| `validFrom`, `validUntil` | The window in which it works |
| `perJobCap` | Maximum total for one job |
| `dailyCap` | Maximum reserved per UTC day |
| `totalCap` | Maximum reserved over the mandate's life |
| `maxJobDuration` | Latest allowed review deadline, from now |
| Allowlist | Exact (service version, provider, evaluator) tuples |

Caps count **gross reservations**: a refund does not give the budget back. The owner can revoke a mandate at any time.

## Example

The live `data.transform` mandate on Aevum allows 0.20 tUSD8 per job and 0.40 in total.
