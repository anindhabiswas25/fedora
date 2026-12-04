# ADR-004: Evaluation acceptance thresholds (`api-replay-v1`)

- **Status:** Accepted for P0
- **Owner:** AI / evaluation
- **PRD:** §16, §17, §18, §19; risks R1, R5, R8
- **Code:** `apps/evaluator/src/evaluate.ts`, `apps/evaluator/src/qualification/`, `packages/profiles`

## Context

The escrow pays out on an evaluator signature, so "evaluation" has to mean something reproducible. Two different questions get mixed up easily:

1. **Delivery.** Did the provider do the contracted inspection, on the agreed target, honestly?
2. **Subject outcome.** Is the application under test healthy?

A provider that finds a broken endpoint has done its job. Paying only for "all green" reports would reward lying.

## Decision

### 1. Delivery verdicts (per job)

The evaluator runs these checks in a fixed order and stops at the first one that fails. All of them are deterministic except replay.

| # | Check | Passes when | Otherwise |
|---|---|---|---|
| 1 | **Integrity** | The manifest is schema-valid and internally consistent; `keccak256(JCS(manifest))` equals the on-chain `evidenceHash`; every listed file's SHA-256 and byte length match the bytes received | **REJECT** `INTEGRITY_MISMATCH` |
| 2 | **Scope** | The manifest and `results.json` carry this `jobId`, `termsHash` (also checked against the chain), `serviceVersionHash`, the agreed `suiteHash` and revision | **REJECT** `SCOPE_MISMATCH` |
| 3 | **Completeness** | Every required artifact is present; `results.json` is well formed; every suite test appears exactly once, with the suite's method and path; no extra tests; the summary counts equal the observations | **REJECT** `MISSING_REQUIRED_WORK` |
| 4 | **Drift** | The target answers and reports the agreed revision, both before and after replay | **INCONCLUSIVE** `ENVIRONMENT_DRIFT` |
| 5 | **Replay** | The evaluator runs the pinned suite twice by itself. Unstable runs (they disagree with each other, or a connection fails) lead to **INCONCLUSIVE** `ENVIRONMENT_DRIFT`. Stable runs that contradict the provider's observations lead to **REJECT** `REPLAY_MISMATCH` | as stated |
| – | Bounded time | The whole evaluation finishes within its budget | **INCONCLUSIVE** `EVALUATOR_UNAVAILABLE` |

If every check passes, the verdict is **ACCEPT** `DELIVERED`. The subject outcome comes from the evaluator's **own** confirmed runs: `DEFECT_FOUND` if any test failed or errored, otherwise `NO_DEFECT_FOUND`.

**Replay compares** `testId`, outcome, HTTP status, transport error, SHA-256 of the response body and the schema result. Timing (`durationMs`, timestamps) is claimed by the worker and is **not compared**. It is labelled as claimed in the evidence.

**Threshold for ACCEPT: exact agreement.** P0 has no tolerance band and no "mostly matched". Fixture targets are deterministic, so any difference is either drift (the evaluator's own runs disagree, so it abstains) or a false report (the runs agree with each other but not with the report, so it rejects).

**Abstention, not guessing.** The evaluator never signs INCONCLUSIVE (the signer refuses to). The job stays `SUBMITTED`. The evaluator may retry while the review window is open. If no ACCEPT or REJECT arrives before `reviewDeadline`, anyone may call `expire` and the vault is refunded in full. `apps/evaluator/test-integration/settlement.test.ts` tests both paths on-chain: drift ending in expiry, and an outage followed by a successful retry.

### 2. Qualification threshold (per service version)

The gold set has 17 cases and 27 trials (`apps/evaluator/src/qualification/cases.ts`). The labels are fixed before any run and bound by `goldCaseSetHash`.

A version is **QUALIFIED** only if **every trial matches its gold label**: zero false accepts, zero false rejects, every refusal correct (and no request sent), and every repeated case succeeding k of k. Otherwise the result is **FAILED**. There is no partial credit and no score.

The report and the passport hold **raw counts only**. Repeated trials of one case are correlated, so they are reported per case ("k of k"), never pooled into a rate. Cost is reported as `null` because qualification trials are unpaid. We do not invent a number.

### 3. Who may be qualified this way

In P0 the gold set drives the **reference runner in-process**. A result therefore says something only about versions that run that runner, which means first-party versions (`providers.first_party`, an operator decision). The runner leaves third-party versions `QUALIFYING` and records nothing about them. Their own worker can only be exercised through the job channel built in Step 5.

## Consequences

- An honest report that finds defects is paid (T-EV02). A self-consistent fabricated "all pass" is rejected and the vault is refunded (T-EV02, on-chain).
- Flaky or moving targets cost the customer nothing: they lead to abstention and then expiry (T-EV03). The provider is also not punished for the target's instability.
- Exact agreement fits fixtures. Real customer targets with non-deterministic bodies (timestamps, request IDs) will need per-test normalisation rules declared in the suite. That is a suite-format change and needs a new ADR.
- The evaluator, the reference worker and the gold set are all built by the same team. This is a **disclosed trust assumption, not independence**. The passport states the assessor's conflict of interest.

## Calibration result (T-EV04, run 2026-12-04)

The confusion matrix has gold decisions as rows and evaluator decisions as columns. Each cell is a trial count.

|              | ACCEPT | REJECT | INCONCLUSIVE |
|---|---|---|---|
| ACCEPT       | 7 | 0 | 0 |
| REJECT       | 0 | 10 | 0 |
| INCONCLUSIVE | 0 | 0 | 6 |

There were 23 evaluated trials and 6 abstentions, all of them warranted. There were 0 false accepts and 0 false rejects, and 0 trials with the right decision but the wrong reason code. On 4 further trials (refusal cases) the worker correctly refused before sending any request.

As a control, an evaluator that skips independent replay shows up as **1 false accept** in the same matrix (`apps/evaluator/test/evaluator.test.ts`, "rubber-stamp"). The metric is not hardwired.

## Revisit when

- A suite needs tolerance for non-deterministic responses.
- `browser-replay-v1` is added: screenshots are not byte-stable.
- P1 introduces hidden or rotated gold cases, or a customer-appointed evaluator.
