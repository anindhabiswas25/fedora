---
title: Status and roadmap
lede: What exists today, what is tested, and what has to happen before real money.
---

# Status and roadmap

## Where we are

The platform was built in phases. **F0** delivered API validation end to end with vaults, mandates, escrow and EIP-712 signatures. **v2** (16 build steps) generalised that into a category platform: profiles, intents, quotes for any category, human review, schedules, workflows, enterprise policy and a dispute escrow.

| Label | Meaning |
| --- | --- |
| PLANNED | Designed, not built |
| IMPLEMENTED | Code exists with unit tests |
| TESTED_LOCAL | Passed end to end on the local devnet |
| TESTED_AEVUM | Jobs settled for real on Aevum testnet |
| ACTIVE_TESTNET | Open for hire on testnet with a qualified provider |

Today one category is ACTIVE_TESTNET, seven are TESTED_AEVUM, three TESTED_LOCAL, one IMPLEMENTED and one PLANNED. The [catalog](/docs/capability-catalog) lists each one with its transactions.

## Gates before real value

- An independent security audit of the contracts
- Legal review of the commercial terms
- Independent external providers and evaluators, not only Fedora-operated ones
- A production chain deployment with longer dispute windows

Until then Fedora is testnet only. There is no token launch planned.
