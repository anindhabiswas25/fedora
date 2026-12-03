# ADR-003: Canonicalization, commitments and golden vectors

- **Status:** Accepted, and frozen by `packages/test-fixtures/typed-data-vectors/vectors.json`
- **Owner:** Backend + blockchain
- **PRD:** §08, §17, §22, §31

## Decision

### Canonical JSON

RFC 8785 JCS, implemented in `packages/domain/src/jcs.ts` and tested against the RFC's own examples and Appendix B number vectors. Non-I-JSON input (NaN, lone surrogates, undefined, bigint, non-plain objects) is rejected rather than coerced.

### Value encoding

| Kind                                     | Encoding                                                                                         |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Token amounts                            | Canonical decimal strings of uint256 base units (`"1600000"`); bigint in code, never JS `number` |
| Deadlines / expiries                     | Integer Unix seconds (fit uint64)                                                                |
| Claimed times (provider/evaluator)       | RFC 3339 UTC strings (`date-time`)                                                               |
| File digests                             | `sha256:<64 lowercase hex>` of the exact bytes                                                   |
| EVM commitments, jobId, mandateId, salts | `0x<64 lowercase hex>`                                                                           |
| Salts                                    | 256-bit random                                                                                   |

### Commitments (keccak256 over UTF-8 JCS bytes)

| Commitment           | Document                                                              | `type` discriminator       |
| -------------------- | --------------------------------------------------------------------- | -------------------------- |
| `serviceVersionHash` | Service manifest                                                      | `fedora.service-manifest`  |
| `termsHash`          | Agreement                                                             | `fedora.agreement`         |
| `evidenceHash`       | Evidence manifest                                                     | `fedora.evidence-manifest` |
| `reasonHash`         | Verdict record (the full off-chain reasoning behind ACCEPT or REJECT) | `fedora.verdict`           |

Every hashed document **must** carry its `type` discriminator. That provides domain separation while keeping the PRD formula `keccak256(UTF8(JCS(doc)))`, so a digest of one document kind can never stand in for another.

### EIP-712

Domain is `Fedora` / `1` / chainId / verifyingContract. Quote is verified by the vault; Verdict and Delivery are verified by the escrow.

```
Quote(bytes32 jobId,address vault,bytes32 mandateId,address provider,address evaluator,address platform,address token,bytes32 serviceVersionHash,bytes32 termsHash,uint256 workerFee,uint256 evaluatorFee,uint256 platformFee,uint64 quoteExpiry,uint64 deliveryDeadline,uint64 reviewDeadline)
Verdict(bytes32 jobId,bytes32 evidenceHash,uint8 decision,bytes32 reasonHash,uint64 validUntil)   // decision: 1 ACCEPT, 2 REJECT
Delivery(bytes32 jobId,bytes32 termsHash,bytes32 evidenceHash)
```

- A Quote is **always derived from the agreement** (`quoteFromAgreement`), so on-chain fees and deadlines cannot drift from the signed terms.
- Signatures must be 65 bytes, low-s, with v ∈ {27, 28}. Both TypeScript (`isCanonicalSignature`) and Solidity (OpenZeppelin `ECDSA`) reject high-s.
- INCONCLUSIVE has no on-chain encoding.

### Allowed tuple key

`keccak256(abi.encode(serviceHash, provider, evaluator))`

### Golden vectors

- `pnpm vectors:generate` regenerates the vectors deterministically from fixed inputs and test-only keys.
- `pnpm vectors:check` fails CI on drift.
- `contracts/test/unit/TypedDataVectors.t.sol` reproduces every value in Solidity.
- `packages/test-fixtures/test/vectors.test.ts` re-derives the Quote hash with a separate hand-written ABI encoding, as a cross-check on viem.

## PRD inconsistencies resolved here

- §08 shows `testSuiteHash` as `0x…` while §17 shows `suiteHash` as `sha256:…`. Both are file digests, so **both use the `sha256:` label**.
- §08 lists `termsVersion` without a value. P0 pins it to `fedora-p0-terms-1`.
- The PRD's illustrative documents have no `type` field. It is now required (see above).

## Change process

Any change to a type string, field order, schema field or hashing rule is a breaking change. It requires a new domain `version` (for EIP-712) or `schemaVersion`, regenerated vectors, and sign-off from the blockchain, backend and AI leads.
