# ADR-001: Custom P0 escrow (vault + shared escrow), not an ERC-8183 conformance claim

- **Status:** Accepted for P0
- **Owner:** Blockchain lead
- **PRD:** §09, §12, §13, §14, §31

## Context

Fedora needs funds to move only under owner-approved limits, through a fixed job lifecycle, to fixed recipients. ERC-8183 (agentic commerce) and ERC-8004 (agent identity) are relevant drafts but still changing, and they don't model per-customer vaults with gross spending caps.

## Decision

1. `VaultFactory` creates one non-upgradeable `FedoraVault` per owner wallet. The token and escrow addresses are immutable. Withdrawals always go to the immutable owner.
2. `JobEscrow` is shared and non-upgradeable. It has one immutable platform-fee recipient and a one-time factory-binding initializer that is locked after deployment and before any funds are accepted.
3. On-chain status enum: `NONE=0, FUNDED=1, SUBMITTED=2, COMPLETED=3, REJECTED=4, EXPIRED=5`. This is frozen and also pinned in `packages/domain/src/states.ts`.
4. Settlement is pull-based: finalization credits claimables, and anyone can call `claim`, which pays only the recorded beneficiary.
5. EIP-712 messages are fixed in `contracts/src/lib/FedoraTypes.sol` (see ADR-003).
6. No proxy, admin sweep, arbitrary hooks or global freeze that could trap refunds.
7. **Aevum-specific:** compile for `shanghai`. OpenZeppelin `ReentrancyGuardTransient` and any other TSTORE/MCOPY code are **forbidden**; use the storage-based `ReentrancyGuard`. `scripts/check-evm-opcodes.py` enforces this in CI.
8. tUSD8 is behind a ZeppelinOS admin-upgradeable proxy (see ADR-005). Funding must check the escrow balance delta, and fee-on-transfer funding is rejected.

## Implementation (Step 2)

- `JobEscrow(token, platform)` → `VaultFactory(token, escrow)` → `escrow.bindFactory(factory)`. Only the deployer can bind, only once, and the factory's `escrow()` and `token()` must match.
- `FedoraVault.fundJob` checks the full §09 ALLOW rule, then forces an exact allowance, calls `createFunded`, and requires the allowance to be fully consumed and the balance delta to equal the total. `JobEscrow.createFunded` independently checks the registered vault, token, platform, parties and deadlines, and its own received-balance delta.
- P0 party rules are enforced in two places: `setAllowed` rejects provider == evaluator; the escrow rejects provider == evaluator and evaluator == platform. If provider == platform, the credits sum.
- `totalLiabilities` equals open job totals plus unclaimed credits. Invariant tests prove `balance == totalLiabilities + donations`.

## Consequences

- We describe the escrow as "ERC-8183-inspired" and never claim conformance. A standards adapter is a separate P2 decision.
- A compromised evaluator key cannot be rotated for jobs already funded; the mitigation is pause plus expiry (PRD §20). This is disclosed in the trust assumptions.
- An independent audit is required before any real-value deployment.
