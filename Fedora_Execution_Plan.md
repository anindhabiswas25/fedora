# Fedora — PM Execution Plan (9 steps)

**Source:** `Fedora_PRD.md` v1.0, all 32 sections, read end to end. `Fedora_PRD.docx` has the same content.
**Author role:** Product Manager
**How to read this plan:** the steps are ordered by **dependency, not by calendar**. Each step starts when the steps it depends on have met their exit gates, and the gates define "done", not dates. Steps 2, 3 and 4 can run in parallel once Step 1 is complete.
**Team assumption:** 4 people (hackathon max). Leads: **BC** = blockchain, **BE** = backend, **AI** = AI/evaluation, **PM/SEC** = product + security/platform.

---

## 0. What we are building, in one paragraph

Fedora is an API-first B2B **procurement + assurance** layer for third-party AI and automation services. A business deposits tUSD8 into its own vault on QDay Aevum and gives a buyer agent a **capped mandate**. The agent asks for a job, such as "validate my staging API". Fedora finds a **qualified** external provider and gets a **signed fixed-price quote**. The vault funds an **escrow**. The provider runs the job and commits **hashed evidence** on-chain. An **independent evaluator replays** the work and signs ACCEPT or REJECT, and the contract **settles or refunds** with pull-based claims. The thesis is: _"Developers supply capabilities. Businesses retain authority. Fedora establishes evidence-based accountability. QDay settles value."_

**The P0 wedge:** one vertical, independent API (and possibly browser) release verification, built around one profile, `api-replay-v1`. We win by showing a repeatable provider onboarding flow and evidence-backed outcomes. Another agent wallet would not set us apart.

**What we must never cut (PRD §30):** real external provider registration, on-chain enforcement of the contract, real independent replay, and real tUSD8 settlement on Aevum.

---

## 1. The nine steps at a glance

| #   | Step                                                    | Depends on        | Lead            | PRD sections             | Exit gate (one line)                                                      |
| --- | ------------------------------------------------------- | ----------------- | --------------- | ------------------------ | ------------------------------------------------------------------------- |
| 1   | Foundations: schema freeze, ADRs, chain preflight       | —                 | All (PM drives) | 01–04, 08, 11, 27–28, 31 | Golden typed-data vectors frozen; real tUSD8 transfer on Aevum            |
| 2   | Money layer: Vault, Factory, JobEscrow                  | 1                 | BC              | 09, 12–14                | T-SC01–11 green; contracts deployed and verified on 44005                 |
| 3   | Control plane: identity, registry, policy, quotes, data | 1                 | BE              | 05, 07, 09–10, 21–23     | An unrelated provider registers via API; signed quote is issued           |
| 4   | Trust engine: fixture app, worker, evaluator, passport  | 1                 | AI              | 16–19                    | Known defect found and fabricated "all pass" report caught                |
| 5   | Execution and settlement loop (E2E funded job)          | 2, 3, 4           | BE + BC         | 06, 13, 16–17, 22–23     | Live accepted payout **and** live refund, with tx hashes                  |
| 6   | Buyer surface and AI guardrails: CLI, SDKs, agent       | 3 (5 for funding) | AI + BE         | 15, 21–22                | AI-T01–06 pass; full demo flow runnable from the CLI                      |
| 7   | Hardening: failure, security and ops scenarios          | 5, 6              | PM/SEC + all    | 20, 24–26, 28–29         | P0 scenario matrix passes; runbooks and trust assumptions written         |
| 8   | Launch: demo, docs, submission                          | 7                 | PM              | 30                       | Submitted with a reproducible demo and live explorer links                |
| 9   | Post-hackathon: P1 validation → P2 expansion            | 8                 | PM/founder      | 02, 31, 26               | 5 paying pilots with positive contribution, or a pivot per decision rules |

### Critical path

```text
[1] schema + EIP-712 golden vectors + chain preflight
      ├──► [2] contracts ──deploy──┐
      ├──► [3] API/DB/quotes ──────┼──► [5] E2E funded job ──► [7] hardening ──► [8] submit
      └──► [4] fixture app + evaluator ┘          ▲
                                   [6] CLI/SDK ───┘
```

The golden vectors from Step 1 are the single biggest dependency. Contracts, SDKs and the evaluator all sign and verify the same EIP-712 structs and JCS digests. If those vectors drift, every later step breaks quietly.

---

## Step 1: Foundations (schema freeze, ADRs, chain preflight)

**Goal:** Remove ambiguity before four people write code in parallel.

**Build or decide**

- **Monorepo skeleton** as in PRD §27: pnpm workspace with `apps/`, `packages/`, `contracts/`, `providers/`, `fixtures/`, `docs/adr/`. Add LICENSE, SECURITY.md and `.env.example` (placeholders only).
- **Shared schemas** (`packages/schemas`): manifest, agreement, evidence manifest, verdict, events, error object. Use JSON Schema validated by Ajv. OpenAPI 3.1 is generated from these schemas.
- **Money and identifier rules** (`packages/domain`): uint256 base units as decimal strings, no JS `Number`. Hash labels are explicit: SHA-256 for files, keccak256 for typed data and commitments. JCS (RFC 8785) for canonical JSON. `jobId` is 32 random bytes.
- **EIP-712 golden vectors** (`packages/test-fixtures/typed-data-vectors`): domain `Fedora` / `1` / chainId 44005. Quote is verified against the vault, and Verdict and Delivery against the escrow. These vectors are the cross-language contract between Solidity, viem and the SDKs (ADR-003).
- **Chain preflight** (§11): run `cast chain-id`, check token code exists and `decimals()==6`, check a balance, and get tQDAY from the faucet. Do **one real tUSD8 transfer**. Measure block time, `eth_getLogs` range limits and reorg behavior. Those measurements feed ADR-005 (confirmations).
- **ADRs to write now:** 001 (custom escrow, no ERC-8183 conformance claim), 002 (identity and wallet binding), 003 (canonicalization), 005 (confirmations: start at 3 and measure).
- **Key inventory:** five separate keys for deployer, owner, scoped agent signer, provider, evaluator and platform-fee address. Use an encrypted keystore and keep keys out of shell history.

**Exit gate:** vectors are committed and reviewed by BC, BE and AI. The real token transfer is visible on the explorer. Repo CI runs lint, types and a secret scan.

**PM watch-outs**

- **Branding risk (ADR-008):** the hackathon requires a **public repo**, which counts as public branding. "Fedora" collides with Red Hat's Fedora marks. **Decide before anything goes public:** either use "Fedora (working name)" with a no-affiliation disclaimer, or rename the repo and package scope now. Renaming later is expensive.
- **Recruit an external provider at the very start.** "Independent external API registration" is a never-cut item. If no outside developer commits by the time Step 3 is done, fall back to `providers/external-example` built in a separate process with separate keys, and **disclose** that it is first-party (§30).
- Read the official challenge rules, license and starter kit (S1) first. Hackathon eligibility is a gate.

---

## Step 2: Money layer (Vault, Factory, JobEscrow)

**Goal:** Funds and authority are enforced on-chain, not by the backend (SC-01..05, FR-05, FR-08).

**Build**

- `JobEscrow`: shared and non-upgradeable. The platform fee recipient is fixed. A one-time factory-binding initializer is locked after deploy.
- `VaultFactory`: creates one `FedoraVault` per owner wallet. Token and escrow addresses are immutable.
- `FedoraVault`: owner-only `deposit`/`withdrawAvailable`; withdrawals always go to the owner. `createMandate` sets `totalCap`, `dailyCap` (UTC day bucket), `perJobCap`, validity window and `maxJobDuration`. `setAllowed` approves (service, provider, evaluator) tuples. `revokeMandate`. `fundJob(quote, providerSig)` implements the §09 ALLOW rule **atomically**. Caps count **gross reservations**, so refunds do not restore spending authority.
- Escrow lifecycle (§13): `FUNDED → SUBMITTED → COMPLETED | REJECTED`, or `EXPIRED`. `expire` is permissionless. At an exact deadline, submit and settle are already disallowed. Settlement is **pull**: credit claimables on finalization, and `claim` is permissionless but pays only the recorded beneficiary.
- Fee split per job (example 2 tUSD8): accept is 1.6 / 0.25 / 0.15. Reject pays the evaluator 0.25 and refunds 1.75. Expiry refunds 100%.
- Hygiene: OpenZeppelin SafeERC20, `nonReentrant`, custom errors, balance-delta check (reject fee-on-transfer), exact temporary allowance reset. No admin sweep, no proxy, no global freeze that traps refunds.

**Tests (Foundry):** T-SC01–T-SC11 locally with adversarial mocks, plus invariant fuzz for conservation and cap accounting (SC-05). T-SC12 runs the deploy script against Aevum, which **aborts on an unexpected chain, token or code**. Verify the contracts on the explorer and publish a signed deployment manifest (addresses, block, compiler, ABI, commit).

**Exit gate:** all tests green. Contracts are deployed and verified on 44005. Event ABI is **frozen** and handed to BE for the indexer.

**PM watch-outs**

- Use the Aevum-supported compiler and EVM target found in Step 1. Don't assume Cancun opcodes.
- Providers need **tQDAY gas** to call `submit`, because P0 has no paymaster. Document the faucet step in the provider guide; it is onboarding friction.
- Demo sizing: refunded test jobs still consume gross cap. Set the demo mandate caps high enough for rehearsals plus the live run.

---

## Step 3: Control plane (identity, registry, policy, quotes, data)

**Goal:** A business and an unrelated provider can onboard by API, and quotes are deterministic and signed (FR-01..04, FR-10).

**Build** (Fastify modular monolith, PostgreSQL, Redis/BullMQ)

- **Identity:** wallet challenge with nonce, domain and expiry, then a session. Orgs and memberships. Service principals get short-lived scoped tokens. The tenant comes from auth, **never from the request body**.
- **Provider registry:** state machine `DRAFT → ENDPOINT_VERIFIED → QUALIFYING → QUALIFIED → ACTIVE` (with `FAILED`, `SUSPENDED`, `EXPIRED`, `RETIRED`). Endpoint ownership is proved with an HTTPS challenge and SSRF-safe validation. Manifests are signed, canonical and immutable per version. In P0, the payout address must equal the quote signer.
- **Targets and mandates:** an admin registers an approved staging target. `POST /mandates/prepare` returns typed transactions for the owner to sign. The backend never holds owner keys.
- **Procurement (§10):** normalize intent, **filter eligibility first** (active, qualified and unexpired, tenant-approved tuple, data class, capacity), then sort deterministically (preference → price → quality → service ID). Return `NO_ELIGIBLE_SERVICE` rather than downgrading. Quotes expire after 120 s and are signed by the provider with EIP-712. The quote response has the full agreement, `termsHash`, per-recipient totals and deadlines.
- **API conventions (§21):** `/v1`, `Idempotency-Key` on every mutation (same key with a different body returns 409), the typed error object and error codes, cursor pagination, string amounts, and 202 plus polling for async work.
- **Data model (§23):** every tenant table carries `org_id`. Token columns are `NUMERIC(78,0)`. Add the outbox, inbox and idempotency tables, and append-only `audit_events`.

**Exit gate:** API-T01 (tenant isolation), API-T03 (expired or invalid quote) and API-T04 (wrong version or schema) pass. A provider running **outside the repo** registers, proves its endpoint and publishes a manifest. Publish the OpenAPI spec so the SDK and CLI can be built in parallel.

**PM watch-outs:** skip ranking sophistication; it is first on the cut list. Every policy denial must log a **reason**, because the demo shows "unauthorized attempt rejected".

---

## Step 4: Trust engine (fixture app, reference worker, evaluator, passport)

**Goal:** Turn "evaluation" from a slogan into reproducible evidence (FR-03, FR-07, EV-01, EV-02). This is the core of our differentiation.

**Build**

- **`fixtures/staging-app`:** a deterministic synthetic target with **known healthy, broken, malformed, slow (timeout) and out-of-scope endpoints**. Pin it by revision hash. It is the ground truth for qualification, demos and evaluator calibration.
- **`api-replay-v1` profile:** the suite defines test IDs, method (GET or approved), relative path, expected status, JSON-schema assertions, timeouts and fixture identity. The worker submits **observations**, not just pass flags.
- **Reference provider** (`providers/reference-api`): constrained HTTP client with a method allowlist, resolved-IP validation on every redirect, and size and time bounds.
- **Evaluator** (`apps/evaluator`): separate process with its own key. It checks integrity (hashes vs on-chain commitment), scope (jobId, termsHash, suite, revision), completeness (all mandatory test IDs present), **independent replay** on the pinned fixture, and drift. Verdicts:
  - **ACCEPT** means the contracted inspection was delivered, **even if the app under test failed**. "Defect found" is a successful job.
  - **REJECT** means missing, fabricated or materially inconsistent evidence.
  - **INCONCLUSIVE** (drift, flaky target, outage) stays off-chain. It is retried within bounds and otherwise expires into a refund.
- **Qualification and Agent Passport:** **≥12 gold fixtures** (valid, defective, invalid input, timeout, denied scope), with selected cases run **≥3 times**. Report raw counts: valid delivery, detection sensitivity, false accept, false reject, abstention, p50/p95 cost and latency. Show the "all k trials succeed" rate. **No invented percentages.** The passport is signed, scoped, version-bound and expiring. Mark which claims are self-declared and which were observed.

**Exit gate:** T-EV01 (valid report accepted with the correct subject outcome), T-EV02 (honest defect report paid, fabricated pass detected), T-EV03 (drift leads to inconclusive, then expiry), T-EV04 (evaluator confusion matrix on gold cases). ADR-004 (acceptance thresholds) is written.

**PM watch-outs:** `browser-replay-v1` (Playwright) is a **stretch goal**. Start it only after the API replay exit gate is fully green. A worker and evaluator built by the same company is a **disclosed trust assumption**, not independence. Say that plainly in the docs.

---

## Step 5: Execution and settlement loop (end-to-end funded job)

**Goal:** One real job, start to finish, with real money movement on Aevum (FR-06, FR-07, FR-08).

**Build**

- **Indexer** (`apps/indexer`): confirmed-event scanner with a cursor and stored block hashes, overlapping ranges, log dedupe and orphan rollback. Dispatch is **stopped** if canonical funding disappears.
- **Orchestrator** (`apps/orchestrator`): transactional outbox → BullMQ. Delivery is at-least-once with inbox dedupe, compare-and-set on job version, execution leases, backoff with jitter, a DLQ, and a **deadline keeper** that calls `expire` and `claim`.
- **Provider SDK** (`packages/provider-sdk-ts`): **outbound polling** is the recommended P0 path. Flow: lease and ack, independent on-chain `FUNDED` and terms check, run the handler, presigned encrypted artifact upload, build the canonical evidence manifest, compute `evidenceHash = keccak256(UTF8(JCS(manifest)))`, call `submit`, then track status and claims.
- **Artifact service:** per-job encrypted prefix, presigned URLs, size and MIME limits, hash verification, archive and path-traversal limits. Raw evidence is never public.
- **Settlement:** the evaluator signs a typed verdict. Any relayer can submit it but cannot change amounts. Claims are then credited and paid.
- **Receipt API (§17, §22):** chain, token, decimals, all commitments, fee breakdown, verdict **and** subject outcome (for example `ACCEPT` + `DEFECT_FOUND`), each beneficiary's claim and its tx, explorer links, evidence availability and limitations. It must never read like a security certificate.

**Exit gate:** on Aevum, (a) an **accepted** job pays out to provider, evaluator and platform, and (b) a **timeout refund** goes back to the vault. Both have explorer-verified tx hashes. API-T02 (duplicates and replays), API-T05 and API-T06 (a fake tx hash is never marked funded) pass.

**PM watch-outs:** this step is integration, and it will surface Step 1–4 mismatches. Treat it as **integration only**, with no new features added during this step. Check the time budget: 300 s delivery must cover confirmations, queue, 120 s runtime and upload. If Aevum confirmation latency is high (measured in Step 1), widen the deadlines in the quote. Don't shrink safety to fit.

---

## Step 6: Buyer surface and AI guardrails (CLI, SDKs, agent)

**Goal:** Humans, CI and buyer agents use the **same policy-controlled API**. The LLM can propose actions but never holds authority (§05, §15, FR-09). Judges score UX at 15% with no frontend, so the CLI _is_ the UX.

**Build**

- **CLI** (`apps/cli`): `register`, `qualify`, `quote`, `fund`, `receipt` and `expire`, with clear human-readable output, explorer links and readable policy-denial reasons. This drives the demo.
- **Buyer SDK** (`packages/buyer-sdk-ts`): quotes, jobs and receipts. Retries reuse the same idempotency key.
- **Planner (optional LLM):** natural language → strict JSON task proposal → schema validation → policy → discovery. P0 supports **predefined templates only**. Unknown or privileged fields are rejected. There are no shell, network, transfer or `sign_verdict` tools. Provider text and artifacts are treated as **data, not instructions**.
- **Agent tools** (REST first, MCP optional and cut-able): `discover_services`, `get_quote`, `validate_agreement`, `request_funding`, `get_job`, `get_evidence`, `get_receipt`, `request_human_review`.
- **Scoped signer service:** holds only the agent's job-funding key. The on-chain mandate is the real limit, so a leaked agent key cannot exceed caps or withdraw.

**Exit gate:** AI-T01 (injection blocked), AI-T02 (over-budget or unapproved target blocked **outside** the LLM), AI-T03 (ambiguity triggers an approval request), AI-T04 (provider text cannot alter quote or recipient), AI-T05 (loop, step and retry limits), AI-T06 (report separates execution validity, app findings and payment status). Run repeated trials with the frozen model version and cost logs.

**PM watch-outs:** the LLM planner is optional. The CLI plus templates is a complete P0; add the LLM planner only after AI-T01–06 pass. **Never** let the demo imply the model approved spending.

---

## Step 7: Hardening (failure, security and ops scenarios)

**Goal:** Prove the safety story. Safety is 15% of judging and Fedora's whole value proposition.

**Run and record** (actual outputs go into the release report):

- **Security:** T-SEC01 (cross-tenant read returns 404 and is audited), T-SEC02 (injection, unapproved target, forbidden tool), T-SEC03 (redirect to private, metadata or DNS-rebinding address), T-SEC04 (leaked agent credential can't withdraw or exceed the mandate; revocation works), T-SEC06 (oversized, zip-bomb or traversal artifacts).
- **Ops:** T-OP01 (kill a consumer mid-job; no double settlement), T-OP02 (stale RPC or reorg leads to rollback and no premature dispatch), T-OP03 (evaluator down: no accept, then expiry and refund), T-OP04 (**backend offline: direct on-chain `expire`/`claim` via `cast`**, documented).
- **Edge cases (§25):** late submission reverts, parallel jobs over cap revert, revocation during an active job, a fabricated pass report, a target changed mid-job, no eligible provider.
- **Docs:** threat model (SEC-01..12 with residual risks), **trust assumptions** (same-company evaluator, external provider data handling, testnet token has no value, no challenge window in P0, compromised-evaluator-key risk), runbooks (RPC outage, provider timeout, evaluator incident, DB restore, artifact outage).

**Release gates (§29):** zero known critical or high findings. All P0 scenarios pass. Real balance accounting matches the chain. No unsigned or unscoped privileged operation. **No hardcoded simulation presented as real.**

---

## Step 8: Launch (demo, docs, submission)

**Deliverables**

- Public repo with README (quickstart via `docker compose`), license and NOTICE, provider guide, ADRs, OpenAPI spec, deployment manifest, trust assumptions and the test report.
- **3–5 minute demo**, recorded as a backup and also live: register external provider → run qualification (passport with real counts) → owner creates mandate → hire through the CLI → tUSD8 funded → provider reports a **real fixture defect** → evaluator replays → **ACCEPT + DEFECT_FOUND** → claims paid with explorer links → **unauthorized attempt rejected** with a reason → **timeout refund**.
- Judging map: innovation 20 (assurance and outcome evidence, not a spending wallet), technical 15, utility 15, safety 15, UX 15 (CLI), demo 10, docs 10.

**Launch sequence:** code freeze → record the demo and finish docs → submit → rehearse the live demo with pre-funded demo wallets.

**Scope cut order if scope must shrink (§30):** browser profile → MCP adapter → ranking → detailed qualification metrics. Never cut the four non-negotiables in §0.

**Claims discipline:** no "quantum-safe", no "certified", no "enterprise-grade", no claims about competitors lacking features, no projected revenue framed as a forecast.

---

## Step 9: Post-hackathon (P1 validation, then P2 expansion)

**Goal:** Turn a working protocol into evidence of real demand. The north star is **verified paid jobs by returning unrelated customers**, not GMV or transaction count.

| Stage                   | What we do                                                                                                                                                                                                                                               | Exit gate                                                         |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| P1 stage A: discovery   | Interview 30 ICP teams (agencies, AI startups, 5–50-person SaaS teams with frequent releases)                                                                                                                                                            | 5 design partners with **recurring** verification needs           |
| P1 stage B: pilots      | Onboard ~10 external services; run 100 genuine pilot jobs; add requalification and expiry (expiring passports), randomized challenge jobs and customer-appointed evaluators                                                                              | Measured false accept/reject, cost per job, failure modes         |
| P1 stage C: paid pilots | Paid pilots, **only after** the gates below                                                                                                                                                                                                              | 5 paying customers, repeat use, **positive contribution per job** |
| P2                      | Dispute/challenge windows (new contract version), milestones, subscriptions and leases, private or customer-hosted runtime (tiers B/C), SSO, accounting exports, ERC-8004/8183 adapters, Signet/Trellis, PQ credential migration once actually available | Each feature behind its own ADR, audit and compatibility tests    |

**Gates before any real funds:** independent contract audit, application penetration test, ADR-006 (dispute and evaluator recovery), ADR-007 (payments, custody, AML/KYC and stablecoin regulation, including India), privacy review (DPA, retention), signer recovery and incident drills, and QDay mainnet readiness.

**Pricing hypotheses to test, not assume:** free registration, paid assessments (passing not guaranteed), 5–10% take rate, $49–249/month governance plans. Track contribution = fees + subscription − (payment costs + verification subsidy + infrastructure + support + fraud/refunds). Pass-through provider and evaluator fees are **not** revenue.

**Pivot rules (§31):** buyers want private agents → private control plane. Providers pay for assurance but buyers skip the marketplace → evaluation SaaS. Verification costs exceed revenue → raise price or move to higher-value work. Stablecoin friction → compliant payment abstraction. Replay doesn't improve reliability → rework the profiles. Never expand just because transaction counts look large.

---

## Research deep dive: what each source changes in the product

| Ref                                                 | Core finding                                                                                                            | Where it shapes Fedora                                                                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **R1 τ-bench**                                      | Agents that succeed once often fail when the same task is repeated (pass^k drops sharply). Policy-following is fragile. | EV-02 "repeated reliability" metric; ≥3 repeats in qualification; report k and sample size. Step 4.                                  |
| **R2 AgentDojo**                                    | Tool outputs can carry prompt injections; model-level defenses are incomplete.                                          | Provider text and artifacts are data; policy decisions sit outside the LLM; AI-T01/T04, SEC-02. Step 6.                              |
| **R3 Why do multi-agent systems fail (MAST)**       | Failures cluster in specification, inter-agent misalignment, and **verification/termination**.                          | Explicit state machines, hard deadlines, bounded retries, an independent evaluator as the verification stage, T-OP01. Steps 2, 4, 5. |
| **R4 AI Agents That Matter**                        | Benchmarks ignore cost, overfit, and lack reproducibility and holdouts.                                                 | Cost and latency p50/p95 in passports, hidden or rotated sets (P1), contribution per job as a business metric. Steps 4, 9.           |
| **R5 LLM-as-a-Judge (MT-Bench)**                    | LLM judges show position, verbosity and self-preference bias.                                                           | Deterministic checks first; an LLM judge only assists (P1), with randomized order, human calibration and abstention. Step 4.         |
| **R6 AgentHarm**                                    | Agents can be steered into multi-step harmful tool use.                                                                 | Minimal tool surface: no transfer, shell or policy tools; restricted target scope. Step 6.                                           |
| **R7 LEGIT (2026 preprint)**                        | Scoped, configuration-bound credentials for agent marketplaces.                                                         | Passport bound to service version and config hash; self-declared vs observed claims. Step 4.                                         |
| **R8 Reliability without Validity (2026 preprint)** | A consistent judge can still be wrong or biased.                                                                        | Gold-labeled evaluator calibration, confusion matrix, T-EV04. Step 4.                                                                |
| **R9 METR time horizons**                           | Agent success decays as tasks get longer.                                                                               | Short bounded jobs (120 s runtime), `maxJobDuration` on mandates, staged autonomy. Steps 2, 4.                                       |

Standards to read for each step: EIP-712 / EIP-1271 (S14), RFC 8785 JCS (S15) and ERC-20 / OpenZeppelin (S17) for Steps 1–2. ERC-8183 and ERC-8004 (S4–S5) are inspiration only, with no conformance claim. AP2 signed mandates (S18) are the reference for the mandate design. MCP security practices (S7) and A2A (S8) are optional or P2. OWASP GenAI, ASVS and NIST AI RMF (S9, S24) inform Step 7. NIST agent-identity tenets (S6) cover key rotation.

> **Action:** before citing R7 and R8 publicly, confirm the arXiv IDs resolve and read the full text, as the PRD itself requires. Pin the exact revisions.

---

## PM review: gaps and risks found in the PRD

1. **Branding collides with the public-repo requirement.** ADR-008 is listed as a later gate, but the hackathon submission itself is public branding. Decide before anything goes public.
2. **External provider availability is unowned.** It is a never-cut item that depends on someone outside the team. Assign an owner (PM) from the start.
3. **Provider gas friction.** P0 has no paymaster, so every provider needs tQDAY. Document it and pre-fund demo providers.
4. **Job deadline math depends on unmeasured chain behavior.** The 300 s / 600 s windows assume quick confirmations. Measure Aevum in Step 1 (ADR-005).
5. **Integration is the hidden risk.** Steps 2–4 run in parallel against shared vectors, so Step 5 is where mismatches surface. Keep Step 5 free of new features.
6. **Gross caps consume authority even on refunds.** This is intended, but demo and pilot caps must allow for it, or rehearsals will exhaust the mandate.
7. **Compromised evaluator key in P0** cannot be rotated for jobs already funded. The mitigation is pause plus expiry. Disclose it prominently.
8. **Minor spec hygiene:** there is no T-SEC05 in the test table. The UC-02 browser profile is "P0" in §04 but a stretch goal in §18 and §30; label it stretch everywhere. The deadline in the agreement example (300 s gap) differs from the §10 typical values (300/600 s from funding); clarify that quote values bind.
9. **The trust story depends on disclosure.** The evaluator is run by Fedora and providers are external and unconstrained. Make the trust-assumptions doc a first-class deliverable, not an appendix.

---

## Owner and RACI summary

| Area                                       | R (does) | A (signs off) | Consulted |
| ------------------------------------------ | -------- | ------------- | --------- |
| Schemas and typed-data vectors             | BE       | PM            | BC, AI    |
| Contracts, deploy, invariants              | BC       | BC            | SEC       |
| API, DB, orchestration, indexer            | BE       | BE            | BC        |
| Fixtures, evaluator, passport, worker      | AI       | AI            | BE        |
| CLI, SDKs, planner guardrails              | AI + BE  | PM            | SEC       |
| Threat model, runbooks, secrets            | SEC      | PM            | All       |
| Demo, docs, submission, partner recruiting | PM       | PM            | All       |
