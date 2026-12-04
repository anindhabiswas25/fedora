// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {JobEscrow} from "../../src/JobEscrow.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {FedoraVault} from "../../src/FedoraVault.sol";
import {IFedoraVault} from "../../src/interfaces/IFedoraVault.sol";
import {IJobEscrow} from "../../src/interfaces/IJobEscrow.sol";
import {FedoraTypes} from "../../src/lib/FedoraTypes.sol";
import {MockERC20} from "../mocks/MockTokens.sol";

/// @notice Shared setup: one deployed system, one funded vault, one mandate and one approved tuple.
abstract contract FedoraBase is Test {
    uint256 internal constant UNIT = 1e6; // 1 tUSD8
    uint256 internal constant WORKER_FEE = 1_600_000;
    uint256 internal constant EVALUATOR_FEE = 250_000;
    uint256 internal constant PLATFORM_FEE = 150_000;
    uint256 internal constant TOTAL = 2_000_000;

    uint256 internal constant TOTAL_CAP = 20 * UNIT;
    uint256 internal constant DAILY_CAP = 10 * UNIT;
    uint256 internal constant PER_JOB_CAP = 3 * UNIT;
    uint64 internal constant MAX_JOB_DURATION = 1 hours;
    uint64 internal constant START = 1_796_299_000; // a fixed point near the PRD example timestamps

    MockERC20 internal token;
    JobEscrow internal escrow;
    VaultFactory internal factory;
    FedoraVault internal vault;

    address internal deployer = makeAddr("deployer");
    address internal platform = makeAddr("platform");
    address internal owner;
    uint256 internal ownerPk;
    address internal agent;
    uint256 internal agentPk;
    address internal provider;
    uint256 internal providerPk;
    address internal evaluator;
    uint256 internal evaluatorPk;
    address internal stranger = makeAddr("stranger");

    bytes32 internal constant MANDATE = keccak256("mandate-1");
    bytes32 internal constant SERVICE = keccak256("svc_qa_001@1.0.0");
    bytes32 internal constant TERMS = keccak256("terms");

    uint256 internal _nonce;

    function setUp() public virtual {
        vm.warp(START);
        (owner, ownerPk) = makeAddrAndKey("owner");
        (agent, agentPk) = makeAddrAndKey("agent");
        (provider, providerPk) = makeAddrAndKey("provider");
        (evaluator, evaluatorPk) = makeAddrAndKey("evaluator");

        token = _deployToken();
        (escrow, factory) = _deploySystem(address(token));
        vault = _createVault(owner);
        _fundVault(owner, vault, 100 * UNIT);
        _createDefaultMandate(vault, owner, MANDATE);
    }

    // ---------------------------------------------------------------- deployment helpers

    function _deployToken() internal virtual returns (MockERC20) {
        return new MockERC20();
    }

    function _deploySystem(address token_) internal returns (JobEscrow e, VaultFactory f) {
        vm.startPrank(deployer);
        e = new JobEscrow(token_, platform);
        f = new VaultFactory(token_, address(e));
        e.bindFactory(address(f));
        vm.stopPrank();
    }

    function _createVault(address who) internal returns (FedoraVault v) {
        vm.prank(who);
        v = FedoraVault(factory.createVault());
    }

    function _fundVault(address who, FedoraVault v, uint256 amount) internal {
        token.mint(who, amount);
        vm.startPrank(who);
        token.approve(address(v), amount);
        v.deposit(amount);
        vm.stopPrank();
    }

    function _mandateParams() internal view returns (IFedoraVault.MandateParams memory) {
        return IFedoraVault.MandateParams({
            agent: agent,
            validFrom: uint64(vm.getBlockTimestamp()),
            validUntil: uint64(vm.getBlockTimestamp() + 30 days),
            maxJobDuration: MAX_JOB_DURATION,
            totalCap: TOTAL_CAP,
            dailyCap: DAILY_CAP,
            perJobCap: PER_JOB_CAP
        });
    }

    function _createDefaultMandate(FedoraVault v, address who, bytes32 id) internal {
        vm.startPrank(who);
        v.createMandate(id, _mandateParams());
        v.setAllowed(id, SERVICE, provider, evaluator, true);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- quote helpers

    function _nextJobId() internal returns (bytes32) {
        return keccak256(abi.encode("job", ++_nonce));
    }

    function _quote(bytes32 jobId) internal view returns (FedoraTypes.Quote memory q) {
        q = _quoteFor(vault, jobId);
    }

    function _quoteFor(FedoraVault v, bytes32 jobId) internal view returns (FedoraTypes.Quote memory q) {
        q = FedoraTypes.Quote({
            jobId: jobId,
            vault: address(v),
            mandateId: MANDATE,
            provider: provider,
            evaluator: evaluator,
            platform: platform,
            token: v.token(),
            serviceVersionHash: SERVICE,
            termsHash: TERMS,
            workerFee: WORKER_FEE,
            evaluatorFee: EVALUATOR_FEE,
            platformFee: PLATFORM_FEE,
            quoteExpiry: uint64(vm.getBlockTimestamp() + 120),
            deliveryDeadline: uint64(vm.getBlockTimestamp() + 300),
            reviewDeadline: uint64(vm.getBlockTimestamp() + 600)
        });
    }

    function _signQuote(FedoraTypes.Quote memory q, uint256 pk) internal view returns (bytes memory) {
        bytes32 d = FedoraTypes.digest(FedoraTypes.domainSeparator(block.chainid, q.vault), FedoraTypes.hashQuote(q));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, d);
        return abi.encodePacked(r, s, v);
    }

    function _fund(FedoraTypes.Quote memory q) internal {
        bytes memory sig = _signQuote(q, providerPk);
        vm.prank(agent);
        FedoraVault(q.vault).fundJob(q, sig);
    }

    function _fundNew() internal returns (bytes32 jobId, FedoraTypes.Quote memory q) {
        jobId = _nextJobId();
        q = _quote(jobId);
        _fund(q);
    }

    function _submit(bytes32 jobId, bytes32 evidenceHash) internal {
        vm.prank(provider);
        escrow.submit(jobId, evidenceHash);
    }

    function _fundAndSubmit() internal returns (bytes32 jobId, bytes32 evidenceHash) {
        (jobId,) = _fundNew();
        evidenceHash = keccak256(abi.encode("evidence", jobId));
        _submit(jobId, evidenceHash);
    }

    // ---------------------------------------------------------------- verdict helpers

    function _verdict(bytes32 jobId, bytes32 evidenceHash, uint8 decision)
        internal
        view
        returns (FedoraTypes.Verdict memory)
    {
        return FedoraTypes.Verdict({
            jobId: jobId,
            evidenceHash: evidenceHash,
            decision: decision,
            reasonHash: keccak256(abi.encode("reason", jobId, decision)),
            validUntil: uint64(vm.getBlockTimestamp() + 300)
        });
    }

    function _signVerdict(FedoraTypes.Verdict memory v, uint256 pk, address escrow_)
        internal
        view
        returns (bytes memory)
    {
        bytes32 d = FedoraTypes.digest(FedoraTypes.domainSeparator(block.chainid, escrow_), FedoraTypes.hashVerdict(v));
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(pk, d);
        return abi.encodePacked(r, s, vv);
    }

    function _settle(bytes32 jobId, bytes32 evidenceHash, uint8 decision) internal {
        FedoraTypes.Verdict memory v = _verdict(jobId, evidenceHash, decision);
        bytes memory sig = _signVerdict(v, evaluatorPk, address(escrow));
        vm.prank(stranger); // any relayer may submit a valid verdict
        escrow.settle(jobId, v, sig);
    }

    function _status(bytes32 jobId) internal view returns (IJobEscrow.Status) {
        return escrow.getJob(jobId).status;
    }

    function _claimAll(bytes32 jobId) internal {
        address[4] memory who = [provider, evaluator, platform, address(vault)];
        for (uint256 i; i < who.length; ++i) {
            if (escrow.claimable(jobId, who[i]) > 0) {
                vm.prank(stranger);
                escrow.claim(jobId, who[i]);
            }
        }
    }
}
