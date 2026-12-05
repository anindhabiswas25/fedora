# Trust assumptions

What Fedora P0 relies on without proving it, and what happens if each assumption fails. The controls behind
every row are in [`threat-model.md`](threat-model.md); responses are in [`runbooks.md`](runbooks.md).

**This is a testnet system. The token, tUSD8 on QDay Aevum, has no value. Contracts and services are
unaudited.**

## 1. The evaluator is run by the same company as the platform and the reference worker

The evaluator key, the platform fee recipient and the first-party reference provider all belong to Fedora.
The evaluator replays every suite independently against the approved target and signs only what it
observed, but its independence is **organizational, not proven**. Every passport and receipt states the
conflict (`assessor.conflict`, ADR-004).

If it fails: a dishonest evaluator could accept bad work (the provider and the platform are paid) or reject
good work (the customer is refunded, minus the evaluator fee). Fees are bounded by the mandate's per-job
cap. P1 adds customer-appointed evaluators. P2 adds challenge windows.

## 2. External providers handle the target's data as they declare

A provider runs on its own infrastructure. Fedora verifies what it delivers, not how it ran: the declared
runtime tier, model configuration, retention and `trainingOnCustomerData` are copied into passports as
**self-declared**, never as observed.

If it fails: whatever the provider saw of the target can leave Fedora's control. P0 limits the exposure.
Targets are approved staging or fixture systems only (production is refused), the data class is `public`,
and URLs carry no credentials.

## 3. The testnet token has no value

All amounts are tUSD8 on QDay Aevum (chain 44005) or a local Anvil chain. Nothing in this repository
handles money of value. Moving to real funds needs the Step 9 gates: independent audit, penetration test,
ADR-006 (disputes and evaluator recovery) and ADR-007 (payments and regulation).

## 4. There is no challenge window in P0

A signed ACCEPT or REJECT settles immediately and is final. Neither customer nor provider can dispute a
verdict on-chain. A wrong verdict is corrected only off-chain, by agreement. Challenge windows need a new
contract version (P2).

## 5. A compromised evaluator key cannot be rotated for funded jobs

The evaluator address is part of each funded job's terms. If its key leaks, an attacker can sign verdicts
for every SUBMITTED job naming that evaluator, until those jobs' review deadlines pass. The escrow
deliberately has no admin or pause.

The response is in `runbooks.md` ("Evaluator incident"):
- stop the evaluator
- pause new jobs (`PAUSE_NEW_JOBS=1`)
- owners revoke or narrow mandates that allow that evaluator
- deploy a new evaluator key for new jobs

Jobs not yet submitted expire to full refunds. The exposure is bounded by the fees of jobs in flight.

## 6. The chain and its RPC are honest about confirmed state

The indexer marks a job funded only from a confirmed, canonical `JobFunded` event with matching terms, never
from a client-reported transaction hash. It rolls back reorganized blocks and fails closed on RPC errors
(T-OP02, API-T06). It still trusts the configured RPC endpoint's view of the confirmed chain.

If the RPC lies consistently, the platform's projection is wrong. The money on-chain is not affected:
contracts enforce every rule, and anyone can expire and claim directly (T-OP04,
`scripts/recover-onchain.sh`). Production should cross-check more than one RPC.

## 7. The platform's off-chain records are not the source of truth for money

Receipts, job states and claims in Postgres are projections of the chain. If the database is lost or
wrong, the escrow still holds and pays exactly what it owes (T-SC invariants, accounting release gate).
The indexer can rebuild projections from chain events.

## 8. Customers approve their own targets

Fedora tests only targets an owner registered and approved, against pinned suites. It does not check that
the owner is entitled to test that system. That is the customer's responsibility.

## 9. Operators run the services they configure

The keeper and the orchestrator hold no special rights: every call they make is permissionless and
simulated first. If they stop, deadlines still pass on-chain, and anyone can expire and claim (T-OP04).
The API's switches (`PAUSE_NEW_JOBS`, `ALLOW_PRIVATE_TARGETS`, `DEV_PROVIDER_ROUTES`) are operator-controlled.
Private-target and dev-route settings are refused on chain 44005.

## 10. A passport measures behaviour on a public gold set, through the provider's own worker

Third-party versions are qualified on their own worker through unfunded trials (ADR-009). Fedora sees what
the worker delivered and replays it; it cannot see how the worker produced it, and the gold set is public
and fixed in P0, so a provider can tune its worker to it. The passport says who executed the cases
(`observed.executedBy`), states this limitation and carries raw counts only.

If it fails: a worker that passes the gold set can still behave differently on customer jobs. Every paid
job is replayed independently regardless of the passport, so a fabricated report is still rejected and
refunded; the passport only decides eligibility. P1 adds hidden, rotated cases and randomized challenge
jobs.
