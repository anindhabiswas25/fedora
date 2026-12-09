---
title: FedoraVault
lede: A buyer's funds and the rules for spending them.
---

# FedoraVault

## Functions

| Function | Caller | What it does |
| --- | --- | --- |
| `deposit(amount)` | Owner | Pulls tUSD8 into the vault |
| `withdrawAvailable(amount)` | Owner | Withdraws unreserved funds |
| `createMandate(id, params)` | Owner | Creates a capped mandate |
| `setAllowed(...)` | Owner | Allows or removes (service, provider, evaluator) tuples |
| `revokeMandate(id)` | Owner | Stops a mandate immediately |
| `fundJob(quote, providerSig)` | Owner or mandate agent | Checks everything and funds the escrow |

## What fundJob checks

Mandate exists and is active, caller is the owner or agent, time is inside the validity window, the quote names this vault and token, the tuple is allowed, the quote has not expired, the provider's signature is valid, the total is within per-job, daily and total caps, deadlines are ordered and within `maxJobDuration`, and the balance is sufficient. Then it reserves, approves and calls `JobEscrow.createFunded`, and verifies that exactly the total left the vault.
