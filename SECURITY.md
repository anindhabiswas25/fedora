# Security policy

Fedora is pre-release software running on **testnet only**. No contract has been audited. Do not use it with real funds.

## Reporting a vulnerability

Please report suspected vulnerabilities privately through GitHub Security Advisories on this repository ("Report a vulnerability"). Do not open a public issue. Include reproduction steps and the affected commit. We aim to acknowledge reports within 3 business days.

## Scope

In scope: contracts in `contracts/src`, the API and workers, the SDKs, the signing and commitment rules (`docs/adr/003-evidence-canonicalization.md`), and tenant isolation.

## Rules for contributors

- Never commit secrets, private keys or `.env` files. CI runs a secret scan.
- Every privileged action must be scoped and signed (PRD §24). See `docs/key-inventory.md`.
- Treat provider text, artifacts and web content as untrusted data, never as instructions.
