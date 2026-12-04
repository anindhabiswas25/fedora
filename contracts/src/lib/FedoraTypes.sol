// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

/// @title FedoraTypes
/// @notice Frozen EIP-712 message types shared by FedoraVault (Quote) and JobEscrow (Verdict, Delivery).
/// @dev The type strings and encodings are pinned by the golden vectors in
///      packages/test-fixtures/typed-data-vectors/vectors.json (ADR-003). Every field is a static type, so
///      `abi.encode(TYPEHASH, struct)` produces exactly the EIP-712 `encodeData` words.
library FedoraTypes {
    bytes32 internal constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant NAME_HASH = keccak256("Fedora");
    bytes32 internal constant VERSION_HASH = keccak256("1");

    bytes32 internal constant QUOTE_TYPEHASH = keccak256(
        "Quote(bytes32 jobId,address vault,bytes32 mandateId,address provider,address evaluator,address platform,address token,bytes32 serviceVersionHash,bytes32 termsHash,uint256 workerFee,uint256 evaluatorFee,uint256 platformFee,uint64 quoteExpiry,uint64 deliveryDeadline,uint64 reviewDeadline)"
    );
    bytes32 internal constant VERDICT_TYPEHASH = keccak256(
        "Verdict(bytes32 jobId,bytes32 evidenceHash,uint8 decision,bytes32 reasonHash,uint64 validUntil)"
    );
    bytes32 internal constant DELIVERY_TYPEHASH =
        keccak256("Delivery(bytes32 jobId,bytes32 termsHash,bytes32 evidenceHash)");

    /// @notice On-chain verdict decisions. INCONCLUSIVE never goes on-chain.
    uint8 internal constant DECISION_ACCEPT = 1;
    uint8 internal constant DECISION_REJECT = 2;

    struct Quote {
        bytes32 jobId;
        address vault;
        bytes32 mandateId;
        address provider;
        address evaluator;
        address platform;
        address token;
        bytes32 serviceVersionHash;
        bytes32 termsHash;
        uint256 workerFee;
        uint256 evaluatorFee;
        uint256 platformFee;
        uint64 quoteExpiry;
        uint64 deliveryDeadline;
        uint64 reviewDeadline;
    }

    struct Verdict {
        bytes32 jobId;
        bytes32 evidenceHash;
        uint8 decision;
        bytes32 reasonHash;
        uint64 validUntil;
    }

    struct Delivery {
        bytes32 jobId;
        bytes32 termsHash;
        bytes32 evidenceHash;
    }

    function domainSeparator(uint256 chainId, address verifyingContract) internal pure returns (bytes32) {
        return
            keccak256(abi.encode(EIP712_DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, chainId, verifyingContract));
    }

    function hashQuote(Quote memory q) internal pure returns (bytes32) {
        return keccak256(abi.encode(QUOTE_TYPEHASH, q));
    }

    function hashVerdict(Verdict memory v) internal pure returns (bytes32) {
        return keccak256(abi.encode(VERDICT_TYPEHASH, v));
    }

    function hashDelivery(Delivery memory d) internal pure returns (bytes32) {
        return keccak256(abi.encode(DELIVERY_TYPEHASH, d));
    }

    function digest(bytes32 separator, bytes32 structHash) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(hex"1901", separator, structHash));
    }

    /// @notice Key for an approved (service version, provider, evaluator) tuple on a mandate.
    function allowedTupleHash(bytes32 serviceHash, address provider, address evaluator)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(serviceHash, provider, evaluator));
    }

    function totalFees(Quote memory q) internal pure returns (uint256) {
        return q.workerFee + q.evaluatorFee + q.platformFee;
    }
}
