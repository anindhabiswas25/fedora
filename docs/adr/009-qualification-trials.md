# ADR-009: Qualifying third-party workers through trials

- **Status:** Accepted for P0 (Step 8)
- **Owner:** AI / evaluation, backend
- **PRD:** §07, §16, §19, §30; UC-03, FR-03, EV-02
- **Code:** `database/migrations/0003_qualification_trials.sql`, `apps/api/src/modules/qualification-trials.ts`,
  `apps/evaluator/src/qualification/` (`remoteWorker`), `packages/provider-sdk-ts` (`pollTrialOnce`)

## Context

Until Step 8 the qualification runner drove the gold set (ADR-004) through the reference runner
in-process. That is a measurement of the reference implementation, so it could honestly be recorded only
for first-party versions. A third-party version stayed QUALIFYING forever, and the CLI demo test recorded
a hand-written `QUALIFIED` result instead. The launch demo needs an external provider qualified with real
counts, and the passport must describe the worker that actually ran.

Providers are reached only through outbound polling (PRD §16): Fedora never calls a provider's server.

## Decision

1. **A trial per worker case.** For a third-party version the runner turns every gold case whose actor
   is the worker into a *qualification trial*: an agreement naming the version's own payout address and
   `serviceVersionHash` and the platform's chain, against a per-case fixture the runner hosts. The API
   refuses any other subject, and any `jobId` that exists as a real job.
2. **Same channel, same handler.** The provider leases trials with the `provider:jobs` scope on the
   channel it already polls (`POST /v1/provider/trials/lease`) and the SDK runs them with the same
   handler as paid jobs. Paid work goes first; a trial runs only when no funded job is waiting.
3. **Unfunded, never on chain.** A trial is not funded and not submitted. The evidence is delivered
   inline (base64, 160 KiB in all) with an EIP-712 Delivery signature that must recover to the
   agreement's provider. The API checks the manifest, the files against it and the required artifacts.
4. **Replayed like a paid job.** The runner recomputes the evidence hash itself and the evaluator replays
   the delivery with the same checks as on a paid job (ADR-004).
5. **One lease, no retries into a better result.** A trial is leased once, until its delivery deadline.
   Refused, failed, invalid or late deliveries are recorded as such (`no-delivery`); the threshold is
   unchanged: every trial must match its label.
6. **Adversarial cases stay platform-side.** Forged and tampered deliveries measure the evaluator, not the
   worker, so they are still produced from a reference run in-process, for every version.
7. **The passport says who ran the cases.** `observed.executedBy` is `provider-worker` or
   `platform-reference-runner`; a provider-worker passport adds the limitation that the platform sees only
   whether the evidence replays, not how it was produced.

## Consequences

- An external provider is qualified on its own runtime and code; a worker that fabricates results fails
  (integration test: a version that reports every test as passed is recorded FAILED, 0 of its known
  defects detected).
- A provider must run its worker before requesting qualification. `providers/external-example` covers
  onboarding and quoting only, so on its own it fails qualification; this is documented.
- The fixture must be reachable from the provider's worker. On the devnet that is the compose network
  (`QUALIFICATION_FIXTURE_PUBLIC_HOST`); a public deployment needs a publicly reachable fixture host.
- A runner that crashes mid-qualification cannot recreate a trial (trial numbers are unique per
  qualification), so the qualification needs an operator. Accepted for P0; recorded in the release risks.
- The gold set is public and fixed; a provider can overfit to it. Hidden, rotated cases remain P1.
