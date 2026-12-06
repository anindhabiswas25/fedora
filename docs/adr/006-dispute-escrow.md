# ADR-006: dispute escrow v2 (settlement mode `dispute-v1`)

- Status: accepted for **testnet only**. **UNAUDITED.** Deployed on QDay Aevum (44005) and exercised with real
  testnet tUSD8 (plan Step 12). It must not hold real value before an independent audit, a legal review and
  chain readiness (PRD v2 release gates).
- Date: 2026-12-06
- Context: plan Step 12 (PAY-02); PRD v2 §13 and §18.4; tests B-01 to B-07.

## Problem

`JobEscrow` makes an evaluator's signed verdict final immediately. Subjective or contested work needs a
**challenge window**: a bounded period in which the party a verdict goes against can dispute it, and a
fixed, independent role that resolves the dispute.

The PRD requires:

- a new, separately deployed contract version
- no change to `FedoraVault`, `JobEscrow` or existing jobs
- a bounded resolution deadline, claims only after resolution, an expiry fallback and fee conservation
- no admin override

## Decision

**`DisputeEscrow`** (`contracts/src/DisputeEscrow.sol`):

| State | How it is reached |
| --- | --- |
| FUNDED | the job is funded through a vault (as in `JobEscrow`) |
| SUBMITTED | the provider commits its evidence (as in `JobEscrow`) |
| DECIDED | the evaluator's signed Verdict is recorded as a **proposal**; nothing is credited |
| DISPUTED | the party the proposal goes against disputes once, inside the challenge window |
| COMPLETED or REJECTED | by `finalize` after an undisputed window; by the arbitrator's signed Resolution before the resolution deadline; or by `finalize` after an unresolved dispute's deadline, when **the evaluator's verdict stands** |
| EXPIRED | full refund on a missed delivery or review deadline (as in `JobEscrow`) |

**Who disputes:** the vault's immutable owner disputes an ACCEPT; the provider disputes a REJECT. The
mandate agent cannot dispute.

**The arbitrator:**

- is an immutable of the deployment and cannot be changed
- must not be the platform, nor the provider, evaluator or vault owner of any job (checked when the job is
  funded)
- signs a distinct EIP-712 type, `Resolution(bytes32 jobId,bytes32 evidenceHash,uint8 decision,bytes32
  reasonHash,uint64 validUntil)`, in the same "Fedora"/"1" domain bound to this contract
- can choose only ACCEPT or REJECT on the committed evidence, before the deadline. It cannot change amounts
  or recipients.

**Money:**

- **Splits:** the same as `JobEscrow`. ACCEPT pays the worker, evaluator and platform; REJECT pays the
  evaluator and refunds the rest to the vault; an expiry refunds everything.
- **Payouts:** claims are pull-based and permissionless. There is no admin, sweep, pause or upgrade.
- **Invariant:** `balance = liabilities + donations` holds. Nothing is credited before a final state.

**Opting in:** a `VaultFactory` deployed with `DisputeEscrow` creates vaults that fund only it. The factory
and vault code are reused unchanged. A buyer opts in by using such a vault; `JobEscrow`, its factory, its
vaults and its jobs are untouched.

**Settlement adapter registry** (`packages/qday/src/settlement.ts`):

- `fixed-job-v1` → `JobEscrow`
- `dispute-v1` → `DisputeEscrow`, with status names in enum order, `audited: false` and
  `scope: "testnet-only"`

A new financial mode is a new entry and a new contract; existing entries never change.

## Choices and their reasons

| Choice | Reason |
| --- | --- |
| An unresolved dispute keeps the evaluator's verdict (not an automatic refund) | It is predetermined and symmetric, so neither party can win by an arbitrator's silence. A refund default would let buyers grief honest providers, and an accept default the reverse. |
| No dispute bond and no arbitrator fee on chain | Each adds new token flows and new failure modes to review. The P0 arbitrator is operated by Fedora with a separate key, which is disclosed. One dispute per job bounds griefing. |
| The arbitrator is fixed per deployment, not per job | A per-job arbitrator would need new fields in the frozen Quote type. A different arbitrator is a new deployment. |
| Short windows on testnet | The Aevum deployment uses a 900 s challenge window and an 1800 s resolution window, so tests finish in minutes. Production values (days) would be a new deployment. |

## Not done

- **Platform wiring.** The API, indexer, keeper and agreements do not route jobs to `dispute-v1` yet.
  Agreement v2 still allows only `fixed-job-v1`. Wiring a new settlement mode through the generic job
  pipeline is follow-up work, gated on this contract's audit.
- **M-of-N arbitration** and an arbitrator fee.

## Evidence

- Forge unit tests (18), including B-01 to B-07, the PRD §18.4 cases and a Resolution digest pinned in
  TypeScript too.
- Invariants (7) over random sequences including disputes, resolutions and fallbacks.
- On-chain TypeScript tests (6) on Anvil.
- A live run on Aevum: `docs/release-evidence/step-12-dispute-escrow.md`.
