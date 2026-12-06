# Fedora (working name)

**Fedora is an open, governed AI-service marketplace and commerce infrastructure.** Independent providers
publish versioned capabilities; customers purchase them under explicit scope, budget and acceptance policies;
evidence and suitable evaluators determine delivery; QDay settles the resulting financial obligations. API
testing is one reference capability among many.

*Developers build intelligence. Humans retain authority. Fedora establishes accountability. QDay settles value.*

> Status: **the v1 platform (F0) is complete on a local chain (one `docker compose up`) and deployed and run
> end to end on QDay Aevum testnet (`docs/aevum-deployment.md`); testnet only; unaudited.** The horizontal
> platform (PRD v2) is being built step by step: `docs/PLAN-v2-platform.md`. Release notes:
> `docs/step-1-foundations.md` to `docs/step-8-launch.md` (F0) and `docs/release-evidence/` (v2).
> "Fedora" is a working name and is not affiliated with Red Hat or the Fedora Project (see NOTICE).

## Capability status

Only what has a working provider, an independent verifier and passing end-to-end tests is listed as active.
Everything else is planned, not available.

| Category | Reference service | Profile | Status |
| --- | --- | --- | --- |
| `software.api` | API schema and assertion validation | `api-replay-v1` | **active (testnet)**: devnet demo and a live Aevum run |
| `data.transform`, `compute.batch`, `data.retrieve` | data normalization, bounded computation, data procurement | planned | planned (plan steps 6–7) |
| `software.browser`, `software.code`, `ai.assessment` | release QA, code validation, agent assessment | planned | planned (step 8) |
| `research.report`, `documents.extract` | evidence-backed research, document extraction | planned | planned (step 9) |
| `operations.monitor`, `operations.workflow`, `content.generate` | recurring checks, workflows, reviewed content | planned | planned (step 11) |
| `enterprise.private` | customer-hosted private services | planned | planned (steps 13–14) |

## What is here

```text
apps/
  api/             control plane: Fastify /v1 API (identity, registry, targets, mandates, quotes, audit)
  evaluator/       verdicts (integrity, scope, completeness, drift, replay), signing, gold-case
                   qualification on the provider's own worker (trials) and Agent Passport; queue worker
  indexer/         confirmed-depth JobEscrow event indexer with reorg rollback
  orchestrator/    transactional outbox → BullMQ, inbox dedupe, dead letters, deadline keeper
  signer/          scoped signer: holds only the agent key, sends only checked fundJob calls
  cli/             `fedora` command line: register, qualify, principal, org, target, mandate, quote,
                   fund, receipt, expire, agent
providers/
  external-example/  a provider built only on the public API and viem (no @fedora packages)
  reference-api/     first-party api-replay-v1 worker (pinned suites, constrained client)
fixtures/
  staging-app/     deterministic test target: healthy, broken, malformed, slow, flaky, out-of-scope
packages/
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
  test-fixtures/   golden vectors shared by TypeScript and Solidity
contracts/
  src/JobEscrow.sol              shared escrow: fund, submit, settle, expire, pull-based claims
  src/FedoraVault.sol            per-owner treasury with capped agent mandates
  src/VaultFactory.sol           one CREATE2 vault per owner; the escrow's vault registry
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
  release-evidence/              per-step v2 evidence (F0-baseline.md first)
  openapi.yaml                   generated OpenAPI 3.1 for the /v1 API
  adr/                           001 escrow, 002 identity, 003 canonicalization,
                                 004 evaluation thresholds, 005 finality, 009 qualification trials,
                                 010 horizontal expansion (006–008 are reserved by the PRD for later gates)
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
pnpm check       # lint, typecheck, unit tests, vector drift check, forge test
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
