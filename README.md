# Fedora (working name)

**Fedora is a horizontal B2B commerce and assurance infrastructure and marketplace for independent AI
services.** Businesses, humans and buyer agents discover, qualify, purchase and verify services from
independent providers under explicit authority and commercial agreements, with QDay stablecoin settlement.
API testing (`software.api`) was the first reference service; it is not the platform's boundary.

*Developers build intelligence. Humans retain authority. Fedora establishes accountability. QDay settles value.*

> Status: **testnet only, unaudited, not for real funds.** The v1 platform (F0) runs locally with one
> `docker compose up` and is deployed on QDay Aevum testnet (`docs/aevum-deployment.md`). All 16 steps of the
> horizontal platform plan (`docs/PLAN-v2-platform.md`) are built; the release report is
> `docs/release-evidence/step-16-release.md`. "Fedora" is a working name and is not affiliated with Red Hat
> or the Fedora Project (see NOTICE).

## Capability status

From the generated catalog (`docs/capability-catalog.md`, `pnpm catalog:generate`). A label comes only
from recorded evidence: `TESTED_LOCAL` means end-to-end tests on a private chain, `TESTED_AEVUM` means
real jobs settled on Aevum testnet, `ACTIVE_TESTNET` means activated there. None of it is production.

| Category | Profile | Label |
| --- | --- | --- |
| `software.api` | `api-replay-v1` | **ACTIVE_TESTNET** |
| `data.transform` | `data-transform-v1` | **TESTED_AEVUM** |
| `compute.batch` | `compute-replay-v1` | **TESTED_AEVUM** |
| `data.retrieve` | `data-provenance-v1` | **TESTED_AEVUM** |
| `software.browser` | `browser-replay-v1` | TESTED_LOCAL |
| `ai.assessment` | `agent-benchmark-v1` | TESTED_LOCAL |
| `research.report` | `research-source-v1` (human review) | **TESTED_AEVUM** (platform-operated testnet reviewer) |
| `documents.extract` | `document-grounding-v1` (human escalation) | **TESTED_AEVUM** |
| `content.generate` | `human-review-v1` (human review) | **TESTED_AEVUM** (platform-operated testnet reviewer) |
| `operations.monitor` | `monitor-check-v1` | **TESTED_AEVUM** |
| `enterprise.private` | `tenant-policy-v1` (customer gateway) | TESTED_LOCAL |
| `software.code` | `code-test-v1` | IMPLEMENTED: not hireable until a sandbox security review (ADR-011) |
| `operations.workflow` | none | PLANNED: workflows are a platform feature (ADR-014) |

Every category still lacks an independent security audit, a legal review and an independent external
provider; the reference providers are first-party.

## What is here

```text
apps/
  api/             control plane: Fastify /v1 and /v2 API (identity, registry, catalog, quotes, jobs,
                   reviews, schedules, workflows, enterprise governance, leases, evaluator network)
  gateway/         customer gateway: outbound-only, local policy, redacted evidence (enterprise.private)
  mcp/             MCP adapter exposing the scoped buyer tools
  evaluator/       verdicts (integrity, scope, completeness, drift, replay), signing, gold-case
                   qualification on the provider's own worker (trials) and Agent Passport; queue worker
  indexer/         confirmed-depth JobEscrow event indexer with reorg rollback; the audit export that
                   reconciles the database with the chain (`pnpm audit:export`)
  orchestrator/    transactional outbox → BullMQ, inbox dedupe, dead letters, deadline keeper
  signer/          scoped signer: holds only the agent key, sends only checked fundJob calls
  cli/             `fedora` command line: register, qualify, principal, org, target, mandate, quote,
                   fund, receipt, expire, agent
categories/        one profile plugin per category: schemas, gold set, verifier (software-api, data-transform,
                   compute-batch, data-retrieve, software-browser, software-code, ai-assessment,
                   research-report, documents-extract, content-generate, operations-monitor,
                   enterprise-private)
providers/
  external-example/  a provider built only on the public API and viem (no @fedora packages)
  reference-api/     first-party api-replay-v1 worker (pinned suites, constrained client)
fixtures/
  staging-app/     deterministic test target: healthy, broken, malformed, slow, flaky, out-of-scope
packages/
  catalog/         the reviewed category catalog and the generated capability catalog
  plugin-sdk/      profile plugin contract and conformance kit
  telemetry/       OpenTelemetry setup with allowlisted correlation attributes and metrics
  sandbox/         confinement for untrusted code (software.code)
  provider-sdk-py/ Python provider SDK
  agent/           buyer agent: templates, strict proposals, 8-tool gateway, limits, reports
  buyer-sdk-ts/    typed buyer client; retries reuse the idempotency key
  provider-sdk-ts/ provider SDK: quotes, qualification trials, lease, independent on-chain check, upload,
                   deliver, submit
  profiles/        api-replay-v1: suite format and scope rules, runner, evidence bundle
  netguard/        SSRF guard and bounded GET (public IPs pinned, no redirects, size/time caps)
  policy/          eligibility filter, deterministic ranking, off-chain mirror of the vault ALLOW rule
  domain/          money (bigint base units), RFC 8785 JCS, ids, state machines, error codes
  schemas/         frozen JSON Schemas (v1.0) + Ajv validators + cross-field checks
  qday/            Aevum chain config, EIP-712 types, commitments (termsHash, evidenceHash, ...)
  test-fixtures/   golden vectors shared by TypeScript and Solidity; v1 compatibility suite; the
                   cross-category security matrix (docs/release-evidence/security-matrix.md)
contracts/
  src/JobEscrow.sol              shared escrow: fund, submit, settle, expire, pull-based claims
  src/FedoraVault.sol            per-owner treasury with capped agent mandates
  src/VaultFactory.sol           one CREATE2 vault per owner; the escrow's vault registry
  src/DisputeEscrow.sol          opt-in dispute escrow v2 (ADR-006; tested on Aevum, not wired to the platform)
  src/lib/FedoraTypes.sol        frozen EIP-712 types
  test/                          unit, fuzz, invariant and golden-vector tests (T-SC01–T-SC11)
  script/                        Deploy.s.sol, Smoke.s.sol
scripts/
  chain-preflight.sh             PRD §11 preflight (read-only, or --transfer)
  check-evm-opcodes.py           rejects TSTORE/MCOPY/BLOBHASH bytecode (Aevum)
  deploy-contracts.sh            preflight, deploy, then a signed manifest (+ --verify on Blockscout)
  smoke-contracts.sh             accept, reject and expire jobs against a deployment
  fork-rehearsal.sh              the whole deployment on a Shanghai fork of live Aevum
  fund-roles.sh                  gas for signing roles, sent from owner
  localnet.sh                    local Anvil chain with everything deployed and smoke-tested
database/migrations/             PostgreSQL schema (PRD §23)
AGENTS.md, CLAUDE.md             rules for coding agents (product identity, v1 compatibility, honesty)
compose.yaml                     the devnet: chain, contracts, every service, the demo (Dockerfile)
compose.aevum.yaml               the platform on QDay Aevum testnet (infra/aevum/prepare.sh first)
infra/compose.yaml               local Postgres and Redis for development
infra/devnet/                    devnet chain set-up, per-process key loading, runner bootstrap
scripts/demo.sh                  the end-to-end demo (PRD §30)
docs/
  PRD-v2-platform.md             the horizontal platform specification (F1–F4); PRD-v1.md is the F0 baseline
  PLAN-v2-platform.md            the 16-step v2 build plan and its status
  release-evidence/              per-step v2 evidence (F0-baseline.md first; step-16-release.md last)
  capability-catalog.md          generated capability catalog with evidence and missing gates
  openapi.yaml                   generated OpenAPI 3.1 for the /v1 API
  adr/                           001–006 and 009–017 (007 commercial model and 008 name clearance are open founder decisions)
  aevum-deployment.md            the live testnet deployment: addresses, transactions, runs
  provider-guide.md              register, qualify on your own worker, quote, run jobs, get paid
  test-report.md                 every suite, what it proves, and the latest results
  threat-model.md, trust-assumptions.md, runbooks.md
  chain-preflight-report.md      measured Aevum behavior
  key-inventory.md               one key per role
```

## Run it: the whole platform and the demo

Needs Docker with Compose v2. Nothing else.

```bash
docker compose up -d --wait                  # build, deploy the contracts, start every service (~3 min first time)
docker compose run --rm --use-aliases demo   # the end-to-end demo, all through the `fedora` CLI (~3 min)
docker compose down -v                       # stop and forget everything
```

The demo (`scripts/demo.sh`, PRD §30): a provider registers and starts its worker → the platform
qualifies that worker on unfunded gold-case trials (an Agent Passport with raw counts) → a customer owner
approves a staging target and signs a capped mandate → the buyer hires through the CLI and funds in
(mock) tUSD8 through a scoped signer → the provider reports the fixture's real defects, the evaluator
replays them: ACCEPT + DEFECT_FOUND, every claim paid → unauthorized attempts are refused with a reason →
a job nobody delivers is refunded in full by a permissionless timeout.

The devnet is chain 31337 with a mock 6-decimal stablecoin and Anvil's public development keys (derived at
start-up, never stored in the repository). Nothing signed there is valid on Aevum. The API is on
`http://127.0.0.1:8080` (contract: `docs/openapi.yaml`), the chain on `http://127.0.0.1:8545`. To use the CLI
against it from the host: `docker compose exec api node apps/cli/bin/fedora.ts help`.

Building a provider: `docs/provider-guide.md`.

## Develop

Needs Node 24+, pnpm 11 and Foundry 1.8+.

```bash
git submodule update --init --recursive
pnpm install --frozen-lockfile
pnpm check       # lint, typecheck, unit tests (incl. catalog and security-matrix drift), vectors, forge,
                 # opcodes, ABI and OpenAPI drift
pnpm preflight   # read-only checks against QDay Aevum (chain 44005, tUSD8)
pnpm contracts:rehearse   # full deploy + smoke jobs on a fork of live Aevum

# Control plane on a local chain
pnpm infra:up             # Postgres + Redis (Docker)
pnpm localnet             # Anvil, contracts, smoke jobs; addresses in .localnet/env
pnpm test:integration     # API, end-to-end job and CLI demo tests on a private chain
pnpm fedora help          # the command line
```

Running the API against the localnet, with the external provider and the demo, is described in
`docs/step-3-control-plane.md`. The evaluator, gold cases and on-chain verdict tests are described in
`docs/step-4-trust-engine.md`. The funded job loop is in `docs/step-5-execution-loop.md`, and the CLI,
agent guardrails and scoped signer in `docs/step-6-buyer-surface.md`.

## Network

|            |                                                                 |
| ---------- | --------------------------------------------------------------- |
| Chain      | QDay Aevum Testnet, id 44005                                    |
| RPC        | https://rpc-test.qday.info                                      |
| Explorer   | https://explorer-test.qday.info                                 |
| Token      | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals) |
| JobEscrow  | `0x9fbbAf8ED801b1A971fC1DC2E84Ba3CEE0e10F87` (verified)         |
| VaultFactory | `0x6C02D4d24b497685CF054f99c8AcFCC0F2A95A1A` (verified)       |
| EVM target | `shanghai` (TSTORE, MCOPY and BLOBHASH are rejected)            |

## Ground rules

- Money is bigint base units in code and canonical decimal strings on the wire.
- Every hashed document is RFC 8785 canonical JSON with a `type` discriminator (ADR-003).
- The LLM never holds keys or policy authority. Contracts enforce caps; the backend cannot fake confirmations.
- Testnet tokens have no value. Do not use this with real funds.

License: Apache-2.0 (see LICENSE and NOTICE).
