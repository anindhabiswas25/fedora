# Fedora (working name)

**Assurance and commerce infrastructure for enterprise AI services.** Developers supply capabilities. Businesses retain authority. Fedora establishes evidence-based commercial accountability. QDay settles value.

> Status: **Steps 1–3 (Foundations, Money layer, Control plane) complete on a local chain; live Aevum deployment pending faucet funding; testnet only; unaudited.** See `docs/step-1-foundations.md`, `docs/step-2-money-layer.md` and `docs/step-3-control-plane.md`.
> "Fedora" is a working name and is not affiliated with Red Hat or the Fedora Project (see NOTICE).

## What is here

```text
apps/
  api/             control plane: Fastify /v1 API (identity, registry, targets, mandates, quotes, audit)
providers/
  external-example/  a provider built only on the public API and viem (no @fedora packages)
packages/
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
infra/compose.yaml               local Postgres and Redis
docs/
  openapi.yaml                   generated OpenAPI 3.1 for the /v1 API
  adr/                           001 escrow, 002 identity, 003 canonicalization, 005 finality
  chain-preflight-report.md      measured Aevum behavior
  key-inventory.md               one key per role
```

## Quick start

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
pnpm test:integration     # API tests on a private chain and a throwaway database
```

Running the API against the localnet, with the external provider and the demo, is described in
`docs/step-3-control-plane.md`.

## Network

|            |                                                                 |
| ---------- | --------------------------------------------------------------- |
| Chain      | QDay Aevum Testnet, id 44005                                    |
| RPC        | https://rpc-test.qday.info                                      |
| Explorer   | https://explorer-test.qday.info                                 |
| Token      | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals) |
| EVM target | `shanghai` (TSTORE, MCOPY and BLOBHASH are rejected)            |

## Ground rules

- Money is bigint base units in code and canonical decimal strings on the wire.
- Every hashed document is RFC 8785 canonical JSON with a `type` discriminator (ADR-003).
- The LLM never holds keys or policy authority. Contracts enforce caps; the backend cannot fake confirmations.
- Testnet tokens have no value. Do not use this with real funds.

License: Apache-2.0 (see LICENSE and NOTICE).
