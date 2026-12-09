---
title: Architecture
lede: A generic job core, category plugins at the edge, and money on chain.
---

# Architecture
## Three layers

| Layer | What lives there |
| --- | --- |
| **Contracts** | `FedoraVault`, `JobEscrow`, `DisputeEscrow`, `VaultFactory` |
| **Platform** | API, orchestrator, indexer, evaluator, keeper, scoped signer, gateway, MCP adapter |
| **Category plugins** | One profile per kind of work: input schema, fixtures and evaluation |

The job core never reads category fields. A new category is a new plugin; contracts and money types stay unchanged.

## Off chain and on chain

The platform handles discovery, quoting, dispatch, evidence and evaluation. The chain holds what matters for money: who may spend, what is reserved, the evidence hash, the verdict and the payouts. The API's view of a job is a projection of confirmed chain state.

## How a job moves

1. An intent resolves to a category, profile and eligible services.
2. A provider signs a quote; the buyer's vault funds it through a mandate.
3. Once funding is confirmed, the job is dispatched.
4. The provider's worker does the work and uploads evidence.
5. The evaluator signs a verdict; the keeper relays it to the escrow.
6. Each party claims its share.

See [Job lifecycle](/docs/job-lifecycle) for the state machine.
