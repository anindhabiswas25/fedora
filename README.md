# Fedora (working name)

**Assurance and commerce infrastructure for enterprise AI services.** Developers supply capabilities. Businesses retain authority. Fedora establishes evidence-based commercial accountability. QDay settles value.

> Status: **Step 1 (Foundations) complete; testnet only; unaudited.** See `docs/step-1-foundations.md`.
> "Fedora" is a working name and is not affiliated with Red Hat or the Fedora Project (see NOTICE).

## What is here

```text
packages/
  domain/          money (bigint base units), RFC 8785 JCS, ids, state machines, error codes
  schemas/         frozen JSON Schemas (v1.0) + Ajv validators + cross-field checks
  qday/            Aevum chain config, EIP-712 types, commitments (termsHash, evidenceHash, ...)
  test-fixtures/   golden vectors shared by TypeScript and Solidity
contracts/
  src/lib/FedoraTypes.sol        EIP-712 types used by the Step 2 contracts
  test/unit/TypedDataVectors.t.sol
scripts/
  chain-preflight.sh             PRD §11 preflight (read-only, or --transfer)
  check-evm-opcodes.py           rejects TSTORE/MCOPY/BLOBHASH bytecode (Aevum)
docs/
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
```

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
