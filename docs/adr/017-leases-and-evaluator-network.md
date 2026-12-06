# ADR-017: service leases and the external evaluator network

- Status: accepted for testnet (Step 15). Tested locally; not run on Aevum.
- Date: 2026-12-06
- Context: plan Step 15 (LEASE-01, EVAL-02); PRD v2 §19.3 and §19.4; exit tests L-01, E-04 and SEC-03.

## Leases

A lease is a **commercial entitlement**, not a transfer of anything: a time window, a number of jobs
(units) and a concurrency limit for one service version, for one buyer organization.

- **Offer and acceptance:** the provider offers it (`POST /v2/leases`). It does nothing until the buyer
  accepts it, which needs `mandates:write` (owner, admin or finance approver). Either side can revoke it.
- **Use:** an intent may name `leaseId`. In the same transaction that inserts the quote, the lease row is
  locked and one unit is reserved if:
  - the lease is ACTIVE and covers this buyer, this service version and the current chain time
  - used plus reserved units stay below the total
  - reserved units stay below the concurrency limit

  Otherwise the quote is refused and nothing is stored (**L-01**: concurrent requests for the last unit
  get exactly one reservation).
- **Settlement** follows the job's confirmed outcome:

  | Job outcome | The unit is |
  | --- | --- |
  | COMPLETED or REJECTED (work delivered and evaluated) | USED |
  | EXPIRED, or the quote expired or was declined unfunded | RELEASED |

- **Money:** every job is still paid as a fixed-price escrow job, so nothing is charged twice. The PRD's
  "metered fixed-job payments plus time-limited access entitlement"; there is **no prepaid balance**, which
  would need a reviewed contract.

## The evaluator network

- **Operators:** a new organization kind, `evaluator`. Its members register signing keys (`POST
  /v2/evaluators`) with **proof of key control** (an EIP-191 signature over a message naming the
  organization and the address). Each registration declares the profiles it evaluates, a capacity and the
  organizations it is conflicted with. Platform keys cannot be registered.
- **Activation:** only the platform (`catalog:write`) activates or suspends an evaluator. Provider
  organizations hold no evaluator scope.
- **Selection happens before funding:** in quotes (`intent.evaluatorId`) and mandates (`evaluatorIds`
  adds the on-chain approval). An evaluator is excluded (**E-04**) with its reason if:

  | Reason | Meaning |
  | --- | --- |
  | `EVALUATOR_UNAVAILABLE` | not ACTIVE |
  | `EVALUATOR_PROFILE_UNSUPPORTED` | lacks the profile |
  | `EVALUATOR_AT_CAPACITY` | at capacity (re-checked under a lock in the quote's transaction) |
  | `EVALUATOR_DECLARED_CONFLICT` | it declared a conflict with the provider |
  | `EVALUATOR_IS_PROVIDER_ORG` | run by the provider's organization (**SEC-03**) |
  | `EVALUATOR_IS_PROVIDER` | holds the provider's payout key (**SEC-03**) |
  | `EVALUATOR_IN_PROVIDER_ORG` | its key belongs to a member of the provider's organization (**SEC-03**) |
  | `EVALUATOR_SHARES_PEOPLE_WITH_PROVIDER` | a member of its organization, or whoever registered it, is a member of the provider's organization, even with a fresh key (**SEC-03**) |

  On chain, `JobEscrow` already refuses a provider that is its own evaluator.
- **After funding:** the agreement names the evaluator, and only its key settles. If it never signs, the
  job expires at the review deadline and the vault is refunded (the agreed escalation in the existing
  escrow). The dispute escrow (ADR-006) offers arbitration for buyers who opt in.
- **Running one:** an external evaluator runs the same evaluator code (`apps/evaluator`) with its own key.
  It evaluates only jobs whose agreement names that key.

## Limits

- **One evaluator per job.** There is no M-of-N quorum: the existing escrow verifies one key, and claiming
  threshold enforcement would need a reviewed policy contract (PRD v2 §12.3).
- **The evaluator fee is the platform's configured fee.** Evaluators do not set prices yet.
- **No measured calibration** (false acceptance and rejection rates) per evaluator yet.
- **Conflicts are only the links the platform can see:** shared organizations, keys and members. An
  operator who hides a tie behind separate people and keys is not detected; activation is a platform
  review, and the activation route does not yet show the reviewer these links.
- **No subscription renewals,** and no compensation for a provider outage under a lease.
