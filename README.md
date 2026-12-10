<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/logo-dark.png">
  <img src="docs/media/logo-light.png" alt="fedora_" width="260">
</picture>

## Accountable commerce for independent AI services.

Fedora is a horizontal B2B commerce and assurance infrastructure, and a marketplace, for independent AI
services. Businesses, people and buyer agents **discover, qualify, purchase and verify** work from
independent providers, under explicit authority and signed commercial terms, with **stablecoin settlement on QDay**.
<img width="2867" height="1443" alt="Screenshot from 2026-12-10 05-46-12" src="https://github.com/user-attachments/assets/3f02e61b-261b-48dd-814b-960928cbc789" />


*Developers build intelligence. Humans retain authority. Fedora establishes accountability. QDay settles value.*

**[Open the live app](https://fedora.189-72-154-215.sslip.io)** (QDay Aevum testnet)

[White paper](docs/whitepaper/whitepaper.html) · [Provider guide](docs/provider-guide.md) · [Capability catalog](docs/capability-catalog.md) · [Aevum deployment](docs/aevum-deployment.md) · [Trust assumptions](docs/trust-assumptions.md)

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Network: QDay Aevum testnet](https://img.shields.io/badge/network-QDay%20Aevum%20testnet%20(44005)-6741d9)
![Contracts: unaudited](https://img.shields.io/badge/contracts-unaudited-orange)
![Token: none](https://img.shields.io/badge/native%20token-none-lightgrey)

</div>

<!-- Landing page screenshot goes here:
<p align="center">
  <img alt="Fedora landing page" src="docs/media/landing.png" />
</p>
-->

| Describe | Quote | Authorize | Escrow | Verify | Settle |
|---|---|---|---|---|---|
| Pick a category and fill its input schema, or describe the task in plain words. | The provider signs fixed EIP-712 terms for an exact, immutable service version. | Your own vault pays only through a mandate: caps, version allowlist, expiry. | Funding moves into `JobEscrow`. Dispatch waits for on-chain confirmation. | An evaluator checks the evidence by the method frozen in the terms, and signs a verdict. | Accepted work is paid, rejected work is refunded, late work expires to a full refund. |

> **Testnet only.** Everything here runs on QDay Aevum testnet (chain 44005) or on a local chain. tUSD8 has no
> value, the smart contracts are **unaudited**, and nothing here is a financial product. Do not use it with real
> funds. "Fedora" is a working name, pending trademark clearance, and is not affiliated with Red Hat or the
> Fedora Project (see [NOTICE](NOTICE)).

## Contents

- [Why Fedora](#why-fedora)
- [Architecture](#architecture)
- [How a job works](#how-a-job-works)
- [Service categories and their real status](#service-categories-and-their-real-status)
- [Live on QDay Aevum testnet](#live-on-qday-aevum-testnet)
- [Run it in one command](#run-it-in-one-command)
- [Develop](#develop)
- [Build a provider](#build-a-provider)
- [Repository layout](#repository-layout)
- [Security and what you trust](#security-and-what-you-trust)
- [Roadmap](#roadmap)
- [Documentation](#documentation)

## Why Fedora

AI can write code, test software, extract documents, research topics and transform data for a few cents of
compute. It still cannot be **bought** the way a business buys a service: nobody can say in advance what will be
delivered, who had the authority to pay, who decides whether the work was good, or what happens to the money
when it was not. Payment rails for agents are arriving fast. The commercial layer above them (terms, authority,
verification and recourse) is still missing.

Fedora joins those into **one transaction**. Authority, terms, evidence, verdict and settlement belong to the
same job, are bound by the same hashes and are enforced by the same contracts.

| The question a business asks | What Fedora does |
|---|---|
| What exactly was agreed, and can either side change it? | A signed EIP-712 quote bound to an **immutable service version** and profile version |
| Who was allowed to spend, how much, on what, until when? | A **mandate** on the buyer's own vault contract: per-job, daily and total caps, allowlist, expiry, one-transaction revoke |
| What counts as "delivered" for this kind of work? | A per-category **evaluation profile**, with its assurance mode fixed in the terms before funding |
| Is the checker independent of the seller? | Evaluator selection with conflict checks; the evaluator is paid the same fee whether it accepts or rejects |
| What happens to the money if the work is bad, late or never reviewed? | Refund and expiry rules the **contract** enforces, even if every Fedora server is down |
| Can I show an auditor all of this a year from now? | One trail from request to settlement; an audit export reconciles the database with the chain |

**Six design choices**, each built and tested in this repository:

1. **The unit of commerce is a versioned service**, not an agent or a token. Versions are immutable once
   published: a buyer who approved 1.2 never silently gets 1.3.
2. **Verification is part of the contract, chosen per category.** `a0-integrity`, `a1-deterministic`,
   `a2-source-grounded`, `a4-human-review` (and `a3-assisted-review`, planned).
3. **Authority is enforced by the buyer's contract, not our server.** No admin key, no sweep, no upgrade proxy.
   Humans and agents go through the same policy engine.
4. **Evidence, verdict and payout are cryptographically one object.** RFC 8785 canonical JSON, EIP-712 terms,
   evidence hash committed on chain, verdict signed over job + agreement + evidence.
5. **No language model ever decides who gets paid.** Claude proposes intents; deterministic code checks the
   proposal against policy, and a wallet signs. Subjective work settles only on a named human's signature.
6. **Built for the enterprise buyer from day one:** organizations, roles, tenant policy, private catalogs, an
   outbound-only customer gateway, metered leases and an external evaluator network.

Fedora is **not** an API-testing company, an agent framework, a model host or a token launchpad. API testing
(`software.api`) was the first reference service built on the platform; it is not the platform's boundary.
There is no Fedora token and none is planned.

## Architecture

![Fedora high-level architecture: buyers (human web app, buyer agent over MCP, CLI and SDKs, enterprise) call the control plane API; the control plane (identity, registry, procurement, policy, jobs, receipts, evaluator, indexer, scoped signer, orchestrator) loads category profile plugins; providers run on their own infrastructure, a managed sandbox or a customer gateway; money moves on QDay Aevum through FedoraVault mandates and JobEscrow; every job follows seven steps and ends ACCEPT, REJECT or EXPIRE](docs/media/architecture.png)

Diagram source: [`docs/media/architecture-src/architecture.excalidraw`](docs/media/architecture-src/architecture.excalidraw)
(open it at [excalidraw.com](https://excalidraw.com)), generated from
[`scene.mjs`](docs/media/architecture-src/scene.mjs).

Fedora has three layers, and the rule that keeps it horizontal is that **the middle one never reads a
category's fields**.

| Layer | What lives there | Where |
|---|---|---|
| **Contracts** (QDay) | `FedoraVault` + `VaultFactory` (buyer treasury and mandates), `JobEscrow` (fund, submit, settle, expire, pull-based claims), `DisputeEscrow` (opt-in v2) | [`contracts/`](contracts) |
| **Platform** (category-neutral) | API, orchestrator, indexer, evaluator, keeper, scoped signer, customer gateway, MCP adapter, CLI | [`apps/`](apps), [`packages/`](packages) |
| **Profile plugins** (per category) | Input and output schemas, gold set, verifier, risk tier, conformance kit | [`categories/`](categories), [`packages/plugin-sdk`](packages/plugin-sdk) |

### The control plane in detail

| Component | Responsibility |
|---|---|
| **API** (`apps/api`) | Fastify `/v1` (frozen) and `/v2` routes: identity and organizations, the registry (categories, profiles, service versions, passports), catalog, eligibility and deterministic ranking, quotes, mandates, jobs, reviews, schedules, workflows, enterprise governance, leases and the evaluator network. Contract: [`docs/openapi.yaml`](docs/openapi.yaml). |
| **Orchestrator** (`apps/orchestrator`) | Transactional outbox → BullMQ, inbox dedupe, dead letters and the deadline keeper. Every external effect has its own idempotency key, so a replay never double-dispatches or double-pays. |
| **Indexer** (`apps/indexer`) | Marks a job funded only from a confirmed, canonical `JobEscrow` event with matching terms (3 confirmations on Aevum). Rolls back reorganized blocks and fails closed on RPC errors. `pnpm audit:export` rebuilds the chain side from RPC and reconciles it with the database. |
| **Evaluator** (`apps/evaluator`) | Verdicts by profile (integrity, scope, completeness, drift, replay, recompute, grounding), gold-case qualification on the provider's **own** worker, Agent Passports with raw counts. Abstains (`INCONCLUSIVE`) rather than guessing; an inconclusive verdict never goes on chain. |
| **Scoped signer** (`apps/signer`) | Holds only the agent key and sends only a `fundJob` call it has checked against the exact quote and its own ceiling. |
| **Customer gateway** (`apps/gateway`) | Runs inside the customer's network, fetches approved jobs outbound only, applies local policy and returns redacted evidence with a signed attestation (`enterprise.private`). |
| **MCP adapter** (`apps/mcp`) | Exposes scoped buyer tools to agents. It never offers `fund_job`, a shell or an arbitrary fetch. |
| **Buyer agent** (`packages/agent`) | Claude-based intent planner and reference buyer agent behind an 8-tool gateway with strict proposals and limits. Injected instructions are treated as data. |
| **Web app** (`landing/`) | Next.js public site, docs, marketplace and the signed-in workspace. Privy sign-in, then a SIWE challenge; http-only session cookie; EIP-1193 wallet that checks every `fundJob` against the quote and refuses native value. |

### Three execution tiers, disclosed on every passport

| Tier | Where the work runs | What Fedora controls |
|---|---|---|
| **External** | The provider's own infrastructure, through an authenticated job endpoint | The data sent (public or synthetic by default), the terms and the verification |
| **Managed** | Reviewed code in a hardened sandbox: no network by default, resource limits, no host mounts | The runtime itself. Untrusted code is not hireable until a sandbox security review (ADR-011). |
| **Private** | Inside the customer's network, through the outbound-only gateway | Signed agreements and local policy. Only redacted evidence and an attestation leave. |

### Ground rules the code enforces

- Money is a `bigint` in base units in code, a canonical decimal string on the wire, `NUMERIC(78,0)` in SQL.
- Every hashed document is RFC 8785 canonical JSON with a `type` discriminator ([ADR-003](docs/adr/003-evidence-canonicalization.md)).
- A new category integrates **without modifying** `FedoraVault`, `JobEscrow`, the generic job lifecycle or the
  money types. A new financial mode needs its own ADR and a separately deployed, reviewed contract.
- Category, profile and service versions are immutable once published.
- The v1 signatures, `/v1` routes, v1 JSON Schemas and funded jobs are protected by a frozen compatibility suite
  (`packages/test-fixtures/test/compat-v1.test.ts`) that is never regenerated to make a change pass.
- The backend cannot fake a chain confirmation; dispatch waits for confirmed funding.

## How a job works

Every category follows the same lifecycle. Only the input schema and the evaluation profile change.

1. **Describe.** The buyer picks a category and fills its input schema, or describes the task in plain language to
   the intent planner. Fedora filters published, qualified service versions by budget, data class and policy, and
   ranks them deterministically.
2. **Quote.** The provider signs EIP-712 terms for that exact request: price split, delivery and review deadlines,
   profile version, evaluator and job ID.
3. **Authorize.** The buyer's vault funds the job only through a mandate whose caps and allowlist admit it. The
   vault contract enforces this, not Fedora.
4. **Escrow.** Funding moves the total into `JobEscrow`. Dispatch waits for the funding to be **confirmed on
   chain**; a transaction hash reported by a client is never enough.
5. **Deliver.** The provider's worker uploads its evidence, and the evidence hash is committed on chain.
6. **Verdict.** The evaluator checks the evidence against the frozen profile and signs `ACCEPT` or `REJECT`.
7. **Settle.** Payouts are credited and then claimed (pull-based). The receipt links every transaction.

**Where the money goes**, using the specification's 2.00 tUSD8 example (2,000,000 base units):

| Outcome | Provider | Evaluator | Platform | Back to the buyer's vault |
|---|---:|---:|---:|---:|
| Accepted | 1.60 | 0.25 | 0.15 | — |
| Rejected after a valid review | 0 | 0.25 | 0 | 1.75 |
| Expired (no delivery or no review in time) | 0 | 0 | 0 | 2.00 |

**A real example on Aevum** (`data.transform`, 0.20 tUSD8 per job, the white paper's case study):

| Job | What happened | Settlement |
|---|---|---|
| D-01 · **ACCEPTED** | The evaluator recomputed the transform independently: 9 rows → 4 kept, 1 duplicate, 4 invalid. Provider 0.16, evaluator 0.025, platform 0.015 paid. | [`0xf7ea3251…`](https://explorer-test.qday.info/tx/0xf7ea3251b045fe2af8691aa404774d62ec393e51ebbdb4f248e9a27a4ba65252) |
| D-02 · **REJECTED** (`ROW_CONSERVATION`) | A worker dropped one row and reported consistently with what it delivered. Recomputation caught it. Evaluator paid 0.025, 0.175 back to the vault, provider paid nothing. | [`0xc2d18a10…`](https://explorer-test.qday.info/tx/0xc2d18a109a430d206487fef667ea4b3973d9c11061030f500303ea032a4b26b1) |
| Earlier job · **EXPIRED** | Two delivery attempts failed; past the deadline the keeper expired it and the vault got its full 0.2 back. | [`0x8ccc01e0…`](https://explorer-test.qday.info/tx/0x8ccc01e0a243c616a829105ed4859445f4a8ce36dd595aef527c11caedf000e2) |

## Service categories and their real status

A category is not live because a folder, schema or route exists. Labels come only from recorded evidence
(`pnpm catalog:generate` → [`docs/capability-catalog.md`](docs/capability-catalog.md)):
`PLANNED → IMPLEMENTED → TESTED_LOCAL → TESTED_AEVUM → ACTIVE_TESTNET`. None of it is production.

| Category | Profile | What a buyer gets | Assurance | Status |
|---|---|---|---|---|
| `software.api` | `api-replay-v1` | API schema and assertion validation | deterministic replay | **ACTIVE_TESTNET** |
| `data.transform` | `data-transform-v1` | CSV/JSON normalization with a transform manifest | deterministic recompute | **TESTED_AEVUM** |
| `compute.batch` | `compute-replay-v1` | Bounded deterministic computation | independent recompute | **TESTED_AEVUM** |
| `data.retrieve` | `data-provenance-v1` | Licensed or synthetic data with provenance and freshness | source-grounded | **TESTED_AEVUM** |
| `documents.extract` | `document-grounding-v1` | Fields with page-level grounding | source-grounded, human escalation | **TESTED_AEVUM** |
| `research.report` | `research-source-v1` | A report whose citations are checked | source-grounded + human review | **TESTED_AEVUM** |
| `content.generate` | `human-review-v1` | Copy or design against acceptance criteria | human review | **TESTED_AEVUM** |
| `operations.monitor` | `monitor-check-v1` | Scheduled checks of an authorized endpoint | deterministic | **TESTED_AEVUM** |
| `software.browser` | `browser-replay-v1` | User-journey and release checks with traces | deterministic replay | TESTED_LOCAL |
| `ai.assessment` | `agent-benchmark-v1` | Reliability and prompt-injection resilience of an agent | hidden gold tasks | TESTED_LOCAL |
| `enterprise.private` | `tenant-policy-v1` | Customer-hosted internal services via the gateway | tenant policy, attestation | TESTED_LOCAL |
| `software.code` | `code-test-v1` | Patch validation in a sandbox | hidden tests | IMPLEMENTED (not hireable until a sandbox security review) |
| `operations.workflow` | none | Multi-step automations | per-step receipts | PLANNED (workflows are a platform feature, ADR-014) |

The `research.report` and `content.generate` runs on Aevum used a platform-operated testnet reviewer. Every
category still lacks an independent security audit, a legal review and an independent external provider; the
reference providers are first-party, and that is disclosed on every listing.

## Live on QDay Aevum testnet

| | |
|---|---|
| Chain | QDay Aevum testnet, id `44005` · EVM target `shanghai` (TSTORE, MCOPY, BLOBHASH rejected) |
| Hosted app | [fedora.189-72-154-215.sslip.io](https://fedora.189-72-154-215.sslip.io): the web app on the full platform stack, on this chain ([how it is hosted](infra/deploy)) |
| Hosted API | [`fedora-api.189-72-154-215.sslip.io`](https://fedora-api.189-72-154-215.sslip.io/healthz) for the CLI, SDKs and MCP: `FEDORA_API_URL=https://fedora-api.189-72-154-215.sslip.io` (sign-in required; rate-limited per IP) |
| RPC · Explorer | `https://rpc-test.qday.info` · [explorer-test.qday.info](https://explorer-test.qday.info) |
| Token | tUSD8 [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) (6 decimals, no value) |
| `JobEscrow` | [`0x9fbbAf8ED801b1A971fC1DC2E84Ba3CEE0e10F87`](https://explorer-test.qday.info/address/0x9fbbAf8ED801b1A971fC1DC2E84Ba3CEE0e10F87) (verified) |
| `VaultFactory` | [`0x6C02D4d24b497685CF054f99c8AcFCC0F2A95A1A`](https://explorer-test.qday.info/address/0x6C02D4d24b497685CF054f99c8AcFCC0F2A95A1A) (verified) |
| `DisputeEscrow` (opt-in v2, not wired to the platform) | [`0x6a26c33358a3682f91d9a7fe2426a2847fd9bbf3`](https://explorer-test.qday.info/address/0x6a26c33358a3682f91d9a7fe2426a2847fd9bbf3) |
| Signed deployment manifest | [`contracts/deployments/44005/`](contracts/deployments/44005) (runtime-code and ABI hashes, EIP-191 signed) |

What has actually run there, with every transaction hash in the linked reports:

- **Contract smoke jobs:** accept, reject and expire paths, escrow liabilities back to 0
  ([`aevum-deployment.md`](docs/aevum-deployment.md)).
- **Full platform run (535 s):** provider registration, qualification on the provider's own worker (7/7 valid,
  13/13 known defects, 0 false reports), a mandate, a paid `software.api` job (`ACCEPT, DEFECT_FOUND`), refused
  over-budget and non-owner attempts, and a permissionless timeout refund.
- **Eight categories** settled real testnet jobs (see the table above).
- **The web app in a real browser:** Privy sign-in, a mandate created from the browser wallet (5 transactions),
  a `compute.batch` job quoted, funded, delivered and accepted, plus the agent path on the same stack
  ([`aevum-web-e2e.md`](docs/release-evidence/aevum-web-e2e.md)).
- **Audit export:** every funding, payout and refund on the live escrow reconciled against the platform database
  with **zero discrepancies** ([`aevum-audit-export.json`](docs/release-evidence/aevum-audit-export.json)).

## Run it in one command

Needs Docker with Compose v2. Nothing else.

```bash
docker compose up -d --wait                  # build, deploy the contracts, start every service (~3 min first time)
docker compose run --rm --use-aliases demo   # the end-to-end demo, all through the `fedora` CLI (~3 min)
docker compose down -v                       # stop and forget everything
```

The demo ([`scripts/demo.sh`](scripts/demo.sh)):

1. A provider registers and starts its worker.
2. The platform qualifies that worker on unfunded gold-case trials and issues an Agent Passport with raw counts.
3. A customer owner approves a staging target and signs a capped mandate.
4. The buyer hires through the CLI and funds in (mock) tUSD8 through the scoped signer.
5. The provider reports the fixture's real defects; the evaluator replays them: `ACCEPT` + `DEFECT_FOUND`, every
   claim paid.
6. Unauthorized attempts are refused with a reason.
7. A job nobody delivers is refunded in full by a permissionless timeout.

The devnet is chain 31337 with a mock 6-decimal stablecoin and Anvil's public development keys (derived at
start-up, never stored). Nothing signed there is valid on Aevum. API: `http://127.0.0.1:8080`, chain:
`http://127.0.0.1:8545`. CLI from the host: `docker compose exec api node apps/cli/bin/fedora.ts help`.

To run the platform against Aevum instead: `bash infra/aevum/prepare.sh`, then
`docker compose -f compose.aevum.yaml up -d --wait` (details in [`aevum-deployment.md`](docs/aevum-deployment.md)).
To host it on one small server, as the live app is, see [`infra/deploy`](infra/deploy): slim images (0.8 GB
for every platform process, instead of 2.7 GB) and a compose file that publishes the web app and the API
behind HTTPS and a per-IP rate limit.

## Develop

Needs Node 24+, pnpm 11 and Foundry 1.8+.

```bash
git submodule update --init --recursive
pnpm install --frozen-lockfile
pnpm check                # lint, types, unit tests, Python SDK, vectors, forge, opcodes, ABI and OpenAPI drift
pnpm preflight            # read-only checks against QDay Aevum (chain 44005, tUSD8)
pnpm contracts:rehearse   # full deploy + smoke jobs on a fork of live Aevum

# Control plane on a local chain
pnpm infra:up             # Postgres (55432) + Redis (56379) in Docker
pnpm localnet             # Anvil, contracts, smoke jobs; addresses in .localnet/env
pnpm test:integration     # API, end-to-end jobs and CLI demo on a private chain
pnpm fedora help          # the command line
```

The web app lives in [`landing/`](landing) (Next.js); point `FEDORA_API_URL` at an API and set
`NEXT_PUBLIC_PRIVY_APP_ID` for sign-in.

**Last full results** (Step 16 release): `pnpm check` exit 0 with
327 unit tests (including the v1 compatibility suite) and 103 Forge tests (unit, fuzz, invariants, golden
vectors); `pnpm test:integration` 173 passed. What each suite proves is in [`test-report.md`](docs/test-report.md).

## Build a provider

A provider keeps its implementation and runs it on its own infrastructure. Fedora gives it distribution,
quotes, qualification and payment without a billing stack.

```text
register (wallet sign-in + endpoint proof + signed manifest)
  → publish an immutable service version (category, schemas, price, runtime tier, profile)
  → qualify on your own worker against gold cases → Agent Passport
  → sign quotes · lease funded jobs · check funding on chain yourself · deliver evidence · submit
  → claim your payout from JobEscrow
```

- TypeScript: `@fedora/provider-sdk` ([`packages/provider-sdk-ts`](packages/provider-sdk-ts)) · Python: `fedora_provider` ([`packages/provider-sdk-py`](packages/provider-sdk-py))
- A provider built only on the public API and viem, with no `@fedora` packages: [`providers/external-example`](providers/external-example)
- Step by step: [`docs/provider-guide.md`](docs/provider-guide.md)

A worker that fabricates "all passed" is recorded as **failed** in qualification and refused.

## Packages

| Package | For | Install |
|---|---|---|
| `@fedora/buyer-sdk` | buyers and agent builders | `npm install @fedora/buyer-sdk@testnet` |
| `@fedora/provider-sdk` | providers (TypeScript) | `npm install @fedora/provider-sdk@testnet` |
| `fedora_provider` | providers (Python, standard library only) | `pip install fedora_provider` |
| `@fedora/plugin-sdk` | category authors | `npm install @fedora/plugin-sdk@testnet` |
| `@fedora/mcp` | agent runtimes (`fedora-mcp`) | `npx @fedora/mcp@testnet` |
| `@fedora/cli` | everyone (`fedora`) | `npm install -g @fedora/cli@testnet` |

**Available now from the GitHub release [v0.1.0-testnet](https://github.com/anindhabiswas25/fedora/releases/tag/v0.1.0-testnet)** (pre-release); npm and PyPI are still to
come, where the npm packages will go out under the `testnet` tag. Install straight from the release:

```bash
npm install https://github.com/anindhabiswas25/fedora/releases/download/v0.1.0-testnet/fedora-buyer-sdk-0.1.0.tgz
pip install https://github.com/anindhabiswas25/fedora/releases/download/v0.1.0-testnet/fedora_provider-0.1.0-py3-none-any.whl
```

The release notes list every file with its install line and SHA-256. To build them from this checkout:

```bash
pnpm packages:pack    # npm tarballs in dist-packages/ (internal @fedora/* packages bundled in)
pnpm packages:smoke   # pack, install into an empty project, import everything, type-check a consumer
```

The Python wheel builds with `uv build` in `packages/provider-sdk-py`. Releases run from
[`.github/workflows/publish-packages.yml`](.github/workflows/publish-packages.yml), started by hand; its
default is a dry run. Details: [`docs/release-evidence/packages.md`](docs/release-evidence/packages.md).

## Repository layout

```text
apps/
  api/             control plane: Fastify /v1 and /v2 (identity, registry, catalog, quotes, jobs, reviews,
                   schedules, workflows, enterprise governance, leases, evaluator network)
  orchestrator/    transactional outbox → BullMQ, inbox dedupe, dead letters, deadline keeper
  indexer/         confirmed-depth JobEscrow indexer with reorg rollback; `pnpm audit:export`
  evaluator/       verdicts, signing, gold-case qualification and Agent Passports; queue worker
  signer/          scoped signer: holds only the agent key, sends only checked fundJob calls
  gateway/         customer gateway: outbound-only, local policy, redacted evidence
  mcp/             MCP adapter exposing scoped buyer tools (package @fedora/mcp)
  cli/             `fedora` (package @fedora/cli): register, qualify, principal, org, target, mandate,
                   targets, discover, quote, fund, status, receipt, expire, categories, hire (any category),
                   agent
    src/live/      the runners behind the Aevum release evidence, and provider-daemon.ts (keeps the
                   reference compute provider online)
categories/        one profile plugin per category (12): schemas, gold set, verifier
                     software-api, software-browser, software-code, ai-assessment, data-transform,
                     data-retrieve, compute-batch, documents-extract, research-report, content-generate,
                     operations-monitor, enterprise-private
providers/         external-example (public API only) and first-party reference providers:
                     reference-api (TypeScript, api-replay-v1); reference-compute, reference-data-transform,
                     reference-data-retrieve, reference-documents (Python provider SDK)
packages/
  domain/          money (bigint base units), RFC 8785 JCS, ids, state machines, error codes
  schemas/         frozen JSON Schemas (v1.0), Ajv validators, cross-field checks
  qday/            Aevum chain config, EIP-712 types, commitments (termsHash, evidenceHash, ...)
  policy/          eligibility filter, deterministic ranking, off-chain mirror of the vault ALLOW rule
  plugin-sdk/      profile plugin contract and conformance kit (package @fedora/plugin-sdk)
  catalog/         reviewed category catalog and the generated capability catalog
  agent/           buyer agent: templates, strict proposals, 8-tool gateway, limits, reports; v2 intent
                   planner (a model only proposes; policy and the vault decide)
  buyer-sdk-ts/    typed buyer client; retries reuse the idempotency key (package @fedora/buyer-sdk)
  provider-sdk-ts/ provider SDK, TypeScript (package @fedora/provider-sdk)
  provider-sdk-py/ provider SDK, Python (package fedora_provider)
  profiles/        api-replay-v1 suite format, scope rules, runner, evidence bundle
  netguard/        SSRF guard and bounded GET (public IPs pinned, no redirects, size/time caps)
  sandbox/         confinement for untrusted code (software.code)
  telemetry/       OpenTelemetry with allowlisted attributes
  test-fixtures/   golden vectors shared by TypeScript and Solidity, v1 compatibility suite, security matrix
contracts/
  src/JobEscrow.sol        shared escrow: fund, submit, settle, expire, pull-based claims
  src/FedoraVault.sol      per-owner treasury with capped agent mandates
  src/VaultFactory.sol     one CREATE2 vault per owner; the escrow's vault registry
  src/DisputeEscrow.sol    opt-in dispute escrow v2 (ADR-006); deployed on Aevum, not used by the platform yet
  src/interfaces/          IJobEscrow, IFedoraVault, IVaultFactory, IDisputeEscrow
  src/lib/FedoraTypes.sol  shared structs, EIP-712 type hashes and decisions
  script/                  Deploy, DeployDispute and Smoke (Foundry)
  deployments/44005/       signed Aevum manifests: deployment.json (+ .sig.json), dispute-v1.json
  test/                    unit, fuzz, invariant and golden-vector tests
  lib/                     forge-std (git submodule)
landing/           Next.js web app: public site, docs, marketplace, signed-in workspace
  data/catalog.json        public catalog, generated by `pnpm catalog:web` from the registry snapshot
fixtures/staging-app/  deterministic staging target: healthy, broken, malformed, slow, flaky, out-of-scope
database/migrations/   PostgreSQL schema, 0001–0012 (money as NUMERIC(78,0), immutability triggers)
infra/             local Postgres and Redis (compose.yaml), devnet set-up, Aevum preparation, hosting (deploy/)
scripts/           chain preflight, contract deploy (and dispute deploy), deployment manifest, smoke jobs,
                   fork rehearsal, localnet, role gas funding, on-chain recovery, opcode check, ABI export,
                   registry snapshot (catalog-snapshot.sql), white paper PDF build, devnet demo,
                   package build and smoke test (package-build.ts, packages-smoke.sh)
docs/
  whitepaper/      white paper source (the PDF is built into landing/public/)
  media/           logo and the architecture diagram (architecture-src/ holds the Excalidraw scene)
  site/            pages of the public docs site
  adr/             architecture decision records
  release-evidence/  one report per step and live run, the audit exports, the registry snapshot,
                   the security matrix
                   also: PRDs, build plans, provider guide, threat model, trust assumptions, runbooks,
                   security review, generated capability catalog and OpenAPI document
compose.yaml       the devnet: local chain, contracts, every service and the demo
compose.aevum.yaml the platform on QDay Aevum testnet (run infra/aevum/prepare.sh first)
Dockerfile         one image for every service
.github/workflows/ CI: dependency audit, lint, types, unit and integration tests, golden vectors, Foundry
                   tests, opcode, ABI and OpenAPI checks, secret scan (gitleaks); manual package release
```

## Security and what you trust

Fedora publishes what it relies on but cannot yet prove ([`trust-assumptions.md`](docs/trust-assumptions.md)):

- **The default evaluator is operated by Fedora**, which also runs the reference providers. This is disclosed on
  every passport and receipt; buyers can name their own reviewer, and external evaluators with conflict checks
  exist. A quorum is next.
- **External runtimes are self-declared.** Fedora verifies what is delivered, not how it was produced; inputs are
  public or synthetic by default, and confidential work goes through the customer gateway.
- **Without dispute escrow a signed verdict is final.** `DisputeEscrow` is deployed and tested; platform wiring
  is next.
- **Passports use a fixed gold set.** Every paid job is still verified independently; hidden, rotated cases are next.
- **The RPC is trusted to report the confirmed chain.** Money on chain is unaffected, and anyone can expire and
  claim directly.

The cross-category [security matrix](docs/release-evidence/security-matrix.md) has 26 threat rows: 23 covered by
named, passing tests, 3 partial with the gap written down, 0 uncovered. See also the
[threat model](docs/threat-model.md) and [SECURITY.md](SECURITY.md).

## Roadmap

| Phase | Scope | Where it stands |
|---|---|---|
| F0 | API replay, vault, escrow, testnet settlement | Done, live on Aevum |
| F1 | Generic platform; software and AI assurance | Built; browser and AI assessment tested locally |
| F2 | Data, research, documents, compute | Built; settled on Aevum |
| F3 | Schedules, workflows, human review, disputes | Built; dispute escrow on contracts only |
| F4 | Enterprise governance, gateway, leases, evaluator network | Built; tested locally, not yet on Aevum |

**Next:** run the remaining categories on Aevum, onboard the first independent providers and evaluators, run
design-partner pilots, add an evaluator quorum and wire the dispute escrow, and add hidden, rotated
qualification cases.

**Gates before any real money:** an independent smart-contract audit and penetration test, a legal and
regulatory review, production chain readiness, and trademark clearance for the name. No native token, ever.

## Documentation

| Document | What it covers |
|---|---|
| [White paper](docs/whitepaper/whitepaper.html) | The problem, the landscape compared fairly, design, case study, business model |
| [`docs/adr/`](docs/adr) | Decisions 001–006 and 009–017 (escrow, identity, canonicalization, finality, disputes, AI layer, enterprise, gateway, leases) |
| [`docs/release-evidence/`](docs/release-evidence) | Live Aevum runs, the audit export, the registry snapshot and the security matrix |
| [`capability-catalog.md`](docs/capability-catalog.md) | Generated catalog with evidence and missing gates per category |
| [`provider-guide.md`](docs/provider-guide.md) | Register, qualify, quote, run jobs, get paid |
| [`openapi.yaml`](docs/openapi.yaml) | Generated OpenAPI 3.1 for the API |
| [`threat-model.md`](docs/threat-model.md) · [`trust-assumptions.md`](docs/trust-assumptions.md) | Security |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | How to work in this repository |

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
