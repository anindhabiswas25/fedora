// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {FedoraTypes} from "../../src/lib/FedoraTypes.sol";

/// @notice ADR-010: v2 documents (any category) commit through the unchanged v1 EIP-712 types. The deployed
/// contracts must accept a Quote, Verdict and Delivery whose hashes come from v2 documents, with no change
/// to FedoraTypes. Solidity must reproduce every value in vectors-v2.json.
contract TypedDataVectorsV2Test is Test {
    string internal json;
    uint256 internal constant CHAIN_ID = 44005;

    function setUp() public {
        json = vm.readFile(
            string.concat(vm.projectRoot(), "/../packages/test-fixtures/typed-data-vectors/vectors-v2.json")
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

    function test_quoteCommitsToV2Documents() public view {
        FedoraTypes.Quote memory q = _quote();
        assertEq(q.termsHash, _b32(".documents.agreement.termsHash"));
        assertEq(q.serviceVersionHash, _b32(".documents.serviceManifest.serviceVersionHash"));
        // termsHash and serviceVersionHash are keccak256 of the documents' canonical bytes (ADR-003).
        assertEq(q.termsHash, keccak256(bytes(vm.parseJsonString(json, ".documents.agreement.jcs"))));
        assertEq(
            q.serviceVersionHash, keccak256(bytes(vm.parseJsonString(json, ".documents.serviceManifest.jcs")))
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
        assertEq(signer, q.provider);
        assertEq(FedoraTypes.totalFees(q), 2_000_000);
    }

    function test_verdictHashAndSigner() public view {
        FedoraTypes.Verdict memory v;
        v.jobId = _b32(".verdict.message.jobId");
        v.evidenceHash = _b32(".verdict.message.evidenceHash");
        v.decision = uint8(vm.parseJsonUint(json, ".verdict.message.decision"));
        v.reasonHash = _b32(".verdict.message.reasonHash");
        v.validUntil = uint64(_uint(".verdict.message.validUntil"));
        assertEq(v.evidenceHash, keccak256(bytes(vm.parseJsonString(json, ".documents.evidenceManifest.jcs"))));
        assertEq(v.reasonHash, keccak256(bytes(vm.parseJsonString(json, ".documents.verdictRecord.jcs"))));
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

    function test_allowedTupleUsesV2ServiceHash() public view {
        assertEq(
            FedoraTypes.allowedTupleHash(
                _b32(".allowedTuple.serviceHash"),
                _addr(".allowedTuple.provider"),
                _addr(".allowedTuple.evaluator")
            ),
            _b32(".allowedTuple.tupleHash")
        );
    }

    function test_v1AndV2TermsNeverCollide() public view {
        assertTrue(_b32(".separation.v1TwinTermsHash") != _b32(".separation.v2TermsHash"));
    }
}
