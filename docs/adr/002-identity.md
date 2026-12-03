# ADR-002: Identity, wallet binding and key roles

- **Status:** Accepted for P0
- **Owner:** Backend + security
- **PRD:** §04, §08, §09, §21, §24 (SEC-01, SEC-04, SEC-05)

## Decision

1. **Human sign-in to a wallet:** a challenge-response in EIP-4361 (Sign-In with Ethereum) message format. It includes the domain, a single-use nonce (stored hashed, 5-minute TTL), chainId 44005, issued-at and expiration. A successful verification creates a `wallet_binding` (org, principal, address, verifiedAt, revokedAt) and a session.
2. **Tenant:** always derived from authenticated membership. Never read `orgId` from a request body.
3. **Service principals** (buyer agent, provider SDK, evaluator, CI): opaque scoped tokens, at most 15 minutes, renewable by refresh credentials, and revocable. Scopes are named per route family (`quotes:create`, `jobs:fund`, `provider:jobs:lease` and so on).
4. **One key per role, never shared:**
   - deployer
   - vault owner
   - scoped agent signer (P0 can only call `fundJob` within its mandate)
   - provider signer, which is also the P0 payout address
   - evaluator signer
   - platform-fee recipient

   `docs/key-inventory.md` lists where each key lives.
5. **Key rotation:** each `wallet_binding` row keeps its history. Revocation takes effect at a time T, and historical signatures stay valid for jobs that were already bound (PRD §20, S6).
6. **Contract wallets** (EIP-1271) are P1. P0 accepts only EOA signatures with low-s ECDSA.

## Consequences

The LLM planner never holds key material. The agent signer can only spend within its on-chain mandate, so a leaked agent key is bounded by the caps (T-SEC04).
