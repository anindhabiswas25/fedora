---
title: Signed messages (EIP-712)
lede: Three frozen message types, shared by every contract and SDK.
---

# Signed messages (EIP-712)

All signatures use the domain `name = "Fedora"`, `version = "1"`, the chain ID and the verifying contract.

## Quote (signed by the provider, verified by FedoraVault)

```
Quote(bytes32 jobId, address vault, bytes32 mandateId, address provider, address evaluator,
      address platform, address token, bytes32 serviceVersionHash, bytes32 termsHash,
      uint256 workerFee, uint256 evaluatorFee, uint256 platformFee,
      uint64 quoteExpiry, uint64 deliveryDeadline, uint64 reviewDeadline)
```

## Verdict (signed by the evaluator, verified by JobEscrow)

```
Verdict(bytes32 jobId, bytes32 evidenceHash, uint8 decision, bytes32 reasonHash, uint64 validUntil)
```

## Delivery (signed by the provider for qualification trials)

```
Delivery(bytes32 jobId, bytes32 termsHash, bytes32 evidenceHash)
```

## Stability

The type strings and field order are pinned by golden vectors in the repository, checked in TypeScript, Python and Solidity. They are never changed in place; a new type would ship with a new contract version.
