// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {FedoraTypes} from "../../src/lib/FedoraTypes.sol";

/// @notice Cross-language check: Solidity must reproduce every TypeScript golden vector (ADR-003, Step 1 exit gate).
contract TypedDataVectorsTest is Test {
    string internal json;
    uint256 internal constant CHAIN_ID = 44005;

    function setUp() public {
        json = vm.readFile(
            string.concat(vm.projectRoot(), "/../packages/test-fixtures/typed-data-vectors/vectors.json")
        );
    }

    function _b32(string memory key) internal view returns (bytes32) {
        return vm.parseJsonBytes32(json, key);
    }

    function _addr(string memory key) internal view returns (address) {
        return vm.parseJsonAddress(json, key);
    }

    function _uint(string memory key) internal view returns (uint256) {
        return vm.parseUint(vm.parseJsonString(json, key));
    }

    function _quote() internal view returns (FedoraTypes.Quote memory q) {
        q.jobId = _b32(".quote.message.jobId");
        q.vault = _addr(".quote.message.vault");
        q.mandateId = _b32(".quote.message.mandateId");
        q.provider = _addr(".quote.message.provider");
        q.evaluator = _addr(".quote.message.evaluator");
        q.platform = _addr(".quote.message.platform");
        q.token = _addr(".quote.message.token");
        q.serviceVersionHash = _b32(".quote.message.serviceVersionHash");
        q.termsHash = _b32(".quote.message.termsHash");
        q.workerFee = _uint(".quote.message.workerFee");
        q.evaluatorFee = _uint(".quote.message.evaluatorFee");
        q.platformFee = _uint(".quote.message.platformFee");
        q.quoteExpiry = uint64(_uint(".quote.message.quoteExpiry"));
        q.deliveryDeadline = uint64(_uint(".quote.message.deliveryDeadline"));
        q.reviewDeadline = uint64(_uint(".quote.message.reviewDeadline"));
    }

    function _verdict() internal view returns (FedoraTypes.Verdict memory v) {
        v.jobId = _b32(".verdict.message.jobId");
        v.evidenceHash = _b32(".verdict.message.evidenceHash");
        v.decision = uint8(vm.parseJsonUint(json, ".verdict.message.decision"));
        v.reasonHash = _b32(".verdict.message.reasonHash");
        v.validUntil = uint64(_uint(".verdict.message.validUntil"));
    }

    function test_typeStringsMatch() public view {
        assertEq(FedoraTypes.QUOTE_TYPEHASH, keccak256(bytes(vm.parseJsonString(json, ".typeStrings.Quote"))));
        assertEq(
            FedoraTypes.VERDICT_TYPEHASH, keccak256(bytes(vm.parseJsonString(json, ".typeStrings.Verdict")))
        );
        assertEq(
            FedoraTypes.DELIVERY_TYPEHASH, keccak256(bytes(vm.parseJsonString(json, ".typeStrings.Delivery")))
        );
        assertEq(vm.parseJsonUint(json, ".domain.chainId"), CHAIN_ID);
    }

    function test_domainSeparators() public view {
        assertEq(
            FedoraTypes.domainSeparator(CHAIN_ID, _addr(".domain.vault")),
            _b32(".domain.vaultDomainSeparator")
        );
        assertEq(
            FedoraTypes.domainSeparator(CHAIN_ID, _addr(".domain.escrow")),
            _b32(".domain.escrowDomainSeparator")
        );
    }

    function test_quoteHashAndSigner() public view {
        FedoraTypes.Quote memory q = _quote();
        bytes32 structHash = FedoraTypes.hashQuote(q);
        assertEq(structHash, _b32(".quote.structHash"));
        bytes32 d = FedoraTypes.digest(FedoraTypes.domainSeparator(CHAIN_ID, q.vault), structHash);
        assertEq(d, _b32(".quote.digest"));
        address signer = ECDSA.recover(d, vm.parseJsonBytes(json, ".quote.signature"));
        assertEq(signer, _addr(".quote.signer"));
        assertEq(signer, q.provider, "P0: quote signer is the provider payout address");
        assertEq(FedoraTypes.totalFees(q), 2_000_000);
    }

    function test_verdictHashAndSigner() public view {
        FedoraTypes.Verdict memory v = _verdict();
        bytes32 structHash = FedoraTypes.hashVerdict(v);
        assertEq(structHash, _b32(".verdict.structHash"));
        bytes32 d =
            FedoraTypes.digest(FedoraTypes.domainSeparator(CHAIN_ID, _addr(".domain.escrow")), structHash);
        assertEq(d, _b32(".verdict.digest"));
        assertEq(ECDSA.recover(d, vm.parseJsonBytes(json, ".verdict.signature")), _addr(".verdict.signer"));
        assertEq(v.decision, FedoraTypes.DECISION_ACCEPT);
    }

    function test_deliveryHashAndSigner() public view {
        FedoraTypes.Delivery memory dl = FedoraTypes.Delivery({
            jobId: _b32(".delivery.message.jobId"),
            termsHash: _b32(".delivery.message.termsHash"),
            evidenceHash: _b32(".delivery.message.evidenceHash")
        });
        bytes32 structHash = FedoraTypes.hashDelivery(dl);
        assertEq(structHash, _b32(".delivery.structHash"));
        bytes32 d =
            FedoraTypes.digest(FedoraTypes.domainSeparator(CHAIN_ID, _addr(".domain.escrow")), structHash);
        assertEq(d, _b32(".delivery.digest"));
        assertEq(ECDSA.recover(d, vm.parseJsonBytes(json, ".delivery.signature")), _addr(".delivery.signer"));
    }

    function test_allowedTupleHash() public view {
        assertEq(
            FedoraTypes.allowedTupleHash(
                _b32(".allowedTuple.serviceHash"),
                _addr(".allowedTuple.provider"),
                _addr(".allowedTuple.evaluator")
            ),
            _b32(".allowedTuple.tupleHash")
        );
    }

    function test_rejectsHighSSignature() public view {
        bytes32 d = _b32(".quote.digest");
        (address recovered, ECDSA.RecoverError err,) =
            ECDSA.tryRecover(d, vm.parseJsonBytes(json, ".negative.quoteSignatureHighS"));
        assertEq(recovered, address(0));
        assertEq(uint8(err), uint8(ECDSA.RecoverError.InvalidSignatureS));
    }

    function test_wrongDomainChangesDigest() public view {
        FedoraTypes.Quote memory q = _quote();
        bytes32 structHash = FedoraTypes.hashQuote(q);
        assertEq(
            FedoraTypes.digest(FedoraTypes.domainSeparator(CHAIN_ID + 1, q.vault), structHash),
            _b32(".negative.quoteDigestWrongChain")
        );
        assertTrue(_b32(".negative.quoteDigestWrongChain") != _b32(".quote.digest"));
    }

    function test_settlementTableConserves() public view {
        string[3] memory paths = ["ACCEPTED", "REJECTED", "EXPIRED"];
        for (uint256 i; i < paths.length; ++i) {
            string memory p = string.concat(".settlement.", paths[i]);
            uint256 sum = _uint(string.concat(p, ".provider")) + _uint(string.concat(p, ".evaluator"))
                + _uint(string.concat(p, ".platform")) + _uint(string.concat(p, ".refund"));
            assertEq(sum, 2_000_000);
        }
    }

    /// @dev Any change to a signed field must change the digest (replay across jobs, vaults or fees fails).
    function testFuzz_anyFieldChangeChangesDigest(bytes32 otherJob, uint256 otherFee) public view {
        FedoraTypes.Quote memory q = _quote();
        bytes32 base = FedoraTypes.hashQuote(q);
        vm.assume(otherJob != q.jobId && otherFee != q.workerFee);
        q.jobId = otherJob;
        assertTrue(FedoraTypes.hashQuote(q) != base);
        q = _quote();
        q.workerFee = otherFee;
        assertTrue(FedoraTypes.hashQuote(q) != base);
    }
}
