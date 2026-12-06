# ADR-012: human review as evaluator of record

- Status: accepted for testnet. The reviews module is tested locally (Step 9). It has not been run on
  Aevum or reviewed by an independent party.
- Date: 2026-12-06
- Context: plan Step 9 (reviews module, `research.report`, `documents.extract`); PRD v2 §12.1 (A3 and A4),
  §17.3, §17.4 and §18.4; exit tests H-01, H-02, R-01 and DOC-01.

## Problem

Some deliveries cannot be accepted by automated checks alone:

- whether a cited excerpt really supports a claim
- whether a research conclusion is sound
- what to do with an invoice that looks altered

The PRD says these jobs need an authorized human decision. They must never settle on unreviewed automated
or LLM output (H-01), and a human who signs the exact verdict before the deadline must settle them correctly
(H-02).

The deployed `JobEscrow` cannot be changed. Its only path to settlement is a verdict signed by the job's
evaluator address before `reviewDeadline`. Otherwise anyone may call `expire` after the deadline, which
refunds the vault.

## Decision

**The human reviewer is the evaluator of record.** No contract, ABI, money type or v1 behaviour changes.

| Piece | What it does |
| --- | --- |
| Agreement v2 `review` (optional) | `{ mode: "a4-human-review", reviewer, rubric, onNoDecision: "expire-refund" }`, committed by `termsHash`. A semantic rule requires `evaluator == review.reviewer`, so no other key can settle the job. The provider sees the rubric. |
| Intent v2 `review` (optional) | `{ reviewer, rubric }`. The quote sets the agreement's evaluator to the reviewer. |
| Profile version `review` (optional) | `required` or `optional`, present only with `a4-human-review` in `assuranceModes`, and the reverse. A `required` profile is never quoted without a reviewer (`REVIEW_REQUIRED`). A profile without a review policy refuses review terms. |
| Reviewer eligibility (quote and mandate) | The reviewer must be a human's verified wallet (EIP-4361 sign-in). It must not be the platform evaluator or platform key, the provider's payout address, or a wallet of any member of the provider's organization. |
| Mandate | `POST /v1/mandates/prepare` accepts an optional `reviewers` list. Each reviewer is approved on chain as an evaluator for every approved v2 version whose profile offers review. The owner's signature on `setAllowed` is the buyer's authority for that reviewer. |
| Platform evaluator | On a reviewed job it **assists and never signs**. It runs the exact reviewed plugin and stores the result as an unsigned **proposal** in `reviews` (migration 0007), then emits `review.required`. |
| Reviewer API | `GET /v2/reviews`, `GET /v2/reviews/{id}`, `POST /v2/reviews/{id}/draft` and `POST /v2/reviews/{id}/decision`. Only the assigned reviewer, signed in with that wallet, can read the evidence. Every read is audited. |
| Verdict | `reviewedVerdict` (plugin SDK) builds the record from the stored proposal plus the reviewer's decision, reason and note. It appends a `review.human` check and the `a4-human-review` mode. The API rebuilds the record and accepts the signature only if both match exactly and the signature recovers to the evaluator of record. The keeper relays the verdict to `JobEscrow.settle` like any other. |
| No decision | The keeper expires the job after `reviewDeadline` and the vault is refunded. A decision after the deadline is refused (`DEADLINE_EXPIRED`). A review is decided once (`STATE_CONFLICT`). |

The rules in `reviewedVerdict`:

- Deterministic checks take precedence. The reviewer can ACCEPT only a proposal that passed every
  automated check.
- An INCONCLUSIVE or REJECT proposal can be rejected or left to expire. It cannot be accepted.
- The reviewer may REJECT any proposal, with a reason code and a note.

## A3 (assisted review by a model)

**Not built.** The plan's decision table proposes the Claude API behind a provider-neutral adapter, and the
founder has not confirmed it.

The A4 design already leaves A3 a safe place: a model's output could only be added to the proposal shown to
the reviewer. It could never sign, settle, or turn an automated REJECT into an ACCEPT.

No profile claims `a3-assisted-review`.

## Alternatives not chosen

| Alternative | Why not |
| --- | --- |
| The platform evaluator signs after a reviewer clicks approve | The verdict would be the platform's signature, not the reviewer's. H-02 asks for the human to sign the exact verdict, and a platform key would also be able to settle without any review. |
| A new escrow with a review or dispute state | A new financial mode needs its own reviewed contract version (plan Step 12, ADR-006). It is not needed for A4 on the current escrow. |
| M-of-N reviewers | A single key is what the current escrow checks. Claiming threshold review would need a policy contract that does not exist (PRD v2 §12.3). |

## Consequences and trust assumptions

- **The reviewer earns the evaluator fee on ACCEPT and on REJECT,** as the escrow already does for
  evaluators. That fee does not depend on the decision. On expiry nothing is paid and the vault gets
  everything back.
- **A buyer may name a reviewer from their own organization.** The provider then relies on the buyer's
  good faith, and the rubric committed in the agreement is its only protection. This is disclosed and not
  solved here. Independent reviewers and appeals belong to Steps 12 and 15.
- **An honest delivery that is never reviewed is not paid.** The job expires to a refund. The provider
  sees the review terms before signing the quote.
- **The review window is the platform's configured one.** Agreements do not yet negotiate it.
- **A proposal is computed once per evidence commitment.** A transient evaluator failure stored as
  INCONCLUSIVE can be rejected or left to expire, but not retried.
