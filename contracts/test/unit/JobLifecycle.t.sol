// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {FedoraBase} from "../utils/FedoraBase.sol";
import {IJobEscrow} from "../../src/interfaces/IJobEscrow.sol";
import {IFedoraVault} from "../../src/interfaces/IFedoraVault.sol";
import {FedoraVault} from "../../src/FedoraVault.sol";
import {FedoraTypes} from "../../src/lib/FedoraTypes.sol";

/// @notice T-SC01 to T-SC04 and T-SC09: settlement paths, duplicates and exact deadline boundaries.
contract JobLifecycleTest is FedoraBase {
    // ---------------------------------------------------------------- T-SC01 accept

    function _assertAcceptedPayout(bytes32 jobId) internal {
        uint256 vaultBefore = token.balanceOf(address(vault));
        _claimAll(jobId);
        assertEq(token.balanceOf(provider), WORKER_FEE, "provider");
        assertEq(token.balanceOf(evaluator), EVALUATOR_FEE, "evaluator");
        assertEq(token.balanceOf(platform), PLATFORM_FEE, "platform");
        assertEq(token.balanceOf(address(vault)), vaultBefore, "no refund on accept");
        assertEq(token.balanceOf(address(escrow)), 0, "escrow drained exactly");
        assertEq(escrow.totalLiabilities(), 0);
    }

    function test_SC01_acceptPassingReport() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        _settle(jobId, ev, FedoraTypes.DECISION_ACCEPT);
        assertEq(uint8(_status(jobId)), uint8(IJobEscrow.Status.COMPLETED));
        _assertAcceptedPayout(jobId);
    }

    /// @dev A report that found a real defect is still a delivered job: same on-chain ACCEPT and payout.
    function test_SC01_acceptReportThatFoundDefect() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        FedoraTypes.Verdict memory v = _verdict(jobId, ev, FedoraTypes.DECISION_ACCEPT);
        v.reasonHash = keccak256("verdict-record: ACCEPT, subjectOutcome=DEFECT_FOUND");
        bytes memory sig = _signVerdict(v, evaluatorPk, address(escrow));
        escrow.settle(jobId, v, sig);
        assertEq(escrow.getJob(jobId).reasonHash, v.reasonHash);
        _assertAcceptedPayout(jobId);
    }

    function test_SC01_fundingMovesExactTotalAndEmits() public {
        bytes32 jobId = _nextJobId();
        FedoraTypes.Quote memory q = _quote(jobId);
        bytes memory sig = _signQuote(q, providerPk);
        uint256 vaultBefore = token.balanceOf(address(vault));
        // Order: the vault records the reservation, then calls the escrow.
        vm.expectEmit(address(vault));
        emit IFedoraVault.JobReserved(MANDATE, jobId, TOTAL, vm.getBlockTimestamp() / 1 days);
        vm.expectEmit(address(escrow));
        emit IJobEscrow.JobFunded(jobId, address(vault), provider, TERMS, TOTAL);
        vm.prank(agent);
        vault.fundJob(q, sig);
        assertEq(vaultBefore - token.balanceOf(address(vault)), TOTAL);
        assertEq(token.balanceOf(address(escrow)), TOTAL);
        assertEq(escrow.totalLiabilities(), TOTAL);
        assertEq(token.allowance(address(vault), address(escrow)), 0, "allowance fully consumed");
        IJobEscrow.Job memory job = escrow.getJob(jobId);
        assertEq(job.vault, address(vault));
        assertEq(job.provider, provider);
        assertEq(job.evaluator, evaluator);
        assertEq(job.termsHash, TERMS);
        assertEq(job.mandateId, MANDATE);
        assertEq(uint8(job.status), uint8(IJobEscrow.Status.FUNDED));
    }

    function test_SC01_ownerCanFundDirectlyUnderMandate() public {
        bytes32 jobId = _nextJobId();
        FedoraTypes.Quote memory q = _quote(jobId);
        bytes memory sig = _signQuote(q, providerPk);
        vm.prank(owner);
        vault.fundJob(q, sig);
        assertEq(uint8(_status(jobId)), uint8(IJobEscrow.Status.FUNDED));
    }

    // ---------------------------------------------------------------- T-SC02 reject

    function test_SC02_rejectPaysEvaluatorAndRefundsRest() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        uint256 vaultBefore = token.balanceOf(address(vault));
        _settle(jobId, ev, FedoraTypes.DECISION_REJECT);
        assertEq(uint8(_status(jobId)), uint8(IJobEscrow.Status.REJECTED));
        assertEq(escrow.claimable(jobId, evaluator), EVALUATOR_FEE);
        assertEq(escrow.claimable(jobId, address(vault)), TOTAL - EVALUATOR_FEE);
        assertEq(escrow.claimable(jobId, provider), 0);
        assertEq(escrow.claimable(jobId, platform), 0, "no platform fee on rejection");
        _claimAll(jobId);
        assertEq(token.balanceOf(evaluator), 250_000);
        assertEq(token.balanceOf(address(vault)) - vaultBefore, 1_750_000);
        assertEq(token.balanceOf(provider), 0);
        assertEq(token.balanceOf(address(escrow)), 0);
    }

    // ---------------------------------------------------------------- T-SC03 expiry

    function test_SC03_noSubmissionExpiresWithFullRefund() public {
        (bytes32 jobId, FedoraTypes.Quote memory q) = _fundNew();
        uint256 vaultBefore = token.balanceOf(address(vault));
        vm.warp(q.deliveryDeadline);
        vm.prank(stranger); // anyone may trigger expiry
        escrow.expire(jobId);
        assertEq(uint8(_status(jobId)), uint8(IJobEscrow.Status.EXPIRED));
        assertEq(escrow.claimable(jobId, evaluator), 0, "no evaluator fee on expiry");
        _claimAll(jobId);
        assertEq(token.balanceOf(address(vault)) - vaultBefore, TOTAL);
        assertEq(escrow.totalLiabilities(), 0);
    }

    function test_SC03_noVerdictExpiresWithFullRefund() public {
        (bytes32 jobId,) = _fundAndSubmit();
        IJobEscrow.Job memory job = escrow.getJob(jobId);
        vm.warp(job.reviewDeadline);
        escrow.expire(jobId);
        assertEq(escrow.claimable(jobId, address(vault)), TOTAL);
        assertEq(escrow.claimable(jobId, provider), 0, "provider unpaid without a verdict");
    }

    // ---------------------------------------------------------------- T-SC04 duplicates

    function test_SC04_duplicateFundingRejectedAndCountersRollBack() public {
        (, FedoraTypes.Quote memory q) = _fundNew();
        uint256 reserved = vault.cumulativeReserved(MANDATE);
        bytes memory sig = _signQuote(q, providerPk);
        vm.prank(agent);
        vm.expectRevert(IJobEscrow.JobExists.selector);
        vault.fundJob(q, sig);
        assertEq(vault.cumulativeReserved(MANDATE), reserved, "failed funding must not consume cap");
    }

    function test_SC04_jobIdReplayAcrossVaultsRejected() public {
        (bytes32 jobId,) = _fundNew();
        (address owner2,) = makeAddrAndKey("owner2");
        FedoraVault vault2 = _createVault(owner2);
        _fundVault(owner2, vault2, 10 * UNIT);
        _createDefaultMandate(vault2, owner2, MANDATE);
        FedoraTypes.Quote memory q2 = _quoteFor(vault2, jobId);
        bytes memory sig = _signQuote(q2, providerPk);
        vm.prank(agent);
        vm.expectRevert(IJobEscrow.JobExists.selector);
        vault2.fundJob(q2, sig);
    }

    function test_SC04_duplicateSubmitSettleClaimExpire() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        vm.prank(provider);
        vm.expectRevert(abi.encodeWithSelector(IJobEscrow.InvalidStatus.selector, IJobEscrow.Status.SUBMITTED));
        escrow.submit(jobId, keccak256("second evidence"));

        FedoraTypes.Verdict memory v = _verdict(jobId, ev, FedoraTypes.DECISION_ACCEPT);
        bytes memory sig = _signVerdict(v, evaluatorPk, address(escrow));
        escrow.settle(jobId, v, sig);
        vm.expectRevert(abi.encodeWithSelector(IJobEscrow.InvalidStatus.selector, IJobEscrow.Status.COMPLETED));
        escrow.settle(jobId, v, sig);

        escrow.claim(jobId, provider);
        vm.expectRevert(IJobEscrow.NothingToClaim.selector);
        escrow.claim(jobId, provider);

        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.expectRevert(abi.encodeWithSelector(IJobEscrow.InvalidStatus.selector, IJobEscrow.Status.COMPLETED));
        escrow.expire(jobId);
        assertEq(token.balanceOf(provider), WORKER_FEE, "paid exactly once");
    }

    function test_SC04_unknownJobCannotMove() public {
        bytes32 ghost = keccak256("ghost");
        vm.expectRevert(abi.encodeWithSelector(IJobEscrow.InvalidStatus.selector, IJobEscrow.Status.NONE));
        escrow.expire(ghost);
        vm.expectRevert(IJobEscrow.NothingToClaim.selector);
        escrow.claim(ghost, provider);
    }

    /// @dev P0 forbids provider == evaluator and evaluator == platform. If provider == platform, the credits sum.
    function test_SC04_coincidingRolesSumClaims() public {
        (address p2, uint256 p2Pk) = makeAddrAndKey("provider-as-platform");
        platform = p2;
        (escrow, factory) = _deploySystem(address(token));
        (address owner2,) = makeAddrAndKey("owner-roles");
        FedoraVault v2 = _createVault(owner2);
        _fundVault(owner2, v2, 10 * UNIT);
        vm.startPrank(owner2);
        v2.createMandate(MANDATE, _mandateParams());
        v2.setAllowed(MANDATE, SERVICE, p2, evaluator, true);
        vm.stopPrank();

        bytes32 jobId = _nextJobId();
        FedoraTypes.Quote memory q = _quoteFor(v2, jobId);
        q.provider = p2;
        bytes memory sig = _signQuote(q, p2Pk);
        vm.prank(agent);
        v2.fundJob(q, sig);
        vm.prank(p2);
        escrow.submit(jobId, keccak256("ev"));
        FedoraTypes.Verdict memory v = _verdict(jobId, keccak256("ev"), FedoraTypes.DECISION_ACCEPT);
        escrow.settle(jobId, v, _signVerdict(v, evaluatorPk, address(escrow)));
        assertEq(escrow.claimable(jobId, p2), WORKER_FEE + PLATFORM_FEE);
        escrow.claim(jobId, p2);
        assertEq(token.balanceOf(p2), WORKER_FEE + PLATFORM_FEE);
    }

    // ---------------------------------------------------------------- T-SC09 exact boundaries

    function test_SC09_submitExactlyAtDeliveryDeadlineReverts() public {
        (bytes32 jobId, FedoraTypes.Quote memory q) = _fundNew();
        vm.warp(q.deliveryDeadline);
        vm.prank(provider);
        vm.expectRevert(IJobEscrow.DeadlinePassed.selector);
        escrow.submit(jobId, keccak256("late"));
    }

    function test_SC09_submitOneSecondBeforeDeadlineSucceeds() public {
        (bytes32 jobId, FedoraTypes.Quote memory q) = _fundNew();
        vm.warp(q.deliveryDeadline - 1);
        _submit(jobId, keccak256("just in time"));
        assertEq(uint8(_status(jobId)), uint8(IJobEscrow.Status.SUBMITTED));
    }

    function test_SC09_expireOneSecondEarlyReverts() public {
        (bytes32 jobId, FedoraTypes.Quote memory q) = _fundNew();
        vm.warp(q.deliveryDeadline - 1);
        vm.expectRevert(IJobEscrow.NotExpirable.selector);
        escrow.expire(jobId);
    }

    function test_SC09_settleExactlyAtReviewDeadlineReverts() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        IJobEscrow.Job memory job = escrow.getJob(jobId);
        FedoraTypes.Verdict memory v = _verdict(jobId, ev, FedoraTypes.DECISION_ACCEPT);
        v.validUntil = job.reviewDeadline + 100;
        bytes memory sig = _signVerdict(v, evaluatorPk, address(escrow));
        vm.warp(job.reviewDeadline);
        vm.expectRevert(IJobEscrow.DeadlinePassed.selector);
        escrow.settle(jobId, v, sig);
        vm.warp(job.reviewDeadline - 1);
        vm.expectRevert(IJobEscrow.NotExpirable.selector);
        escrow.expire(jobId);
        escrow.settle(jobId, v, sig);
    }

    function test_SC09_verdictValidUntilIsExclusive() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        FedoraTypes.Verdict memory v = _verdict(jobId, ev, FedoraTypes.DECISION_ACCEPT);
        v.validUntil = uint64(vm.getBlockTimestamp() + 10);
        bytes memory sig = _signVerdict(v, evaluatorPk, address(escrow));
        vm.warp(v.validUntil);
        vm.expectRevert(IJobEscrow.VerdictExpired.selector);
        escrow.settle(jobId, v, sig);
    }

    function test_SC09_quoteExpiryIsExclusive() public {
        bytes32 jobId = _nextJobId();
        FedoraTypes.Quote memory q = _quote(jobId);
        bytes memory sig = _signQuote(q, providerPk);
        vm.warp(q.quoteExpiry);
        vm.prank(agent);
        vm.expectRevert(IFedoraVault.QuoteExpired.selector);
        vault.fundJob(q, sig);
        vm.warp(q.quoteExpiry - 1);
        vm.prank(agent);
        vault.fundJob(q, sig);
    }

    /// @dev Randomized ordering of lifecycle calls never yields a double payout or a stuck balance.
    function testFuzz_SC09_randomLifecycle(uint8 path, uint32 dt1, uint32 dt2) public {
        (bytes32 jobId, FedoraTypes.Quote memory q) = _fundNew();
        bytes32 ev = keccak256("ev");
        vm.warp(vm.getBlockTimestamp() + (dt1 % 400));
        if (path % 2 == 0 && vm.getBlockTimestamp() < q.deliveryDeadline) _submit(jobId, ev);
        vm.warp(vm.getBlockTimestamp() + (dt2 % 400));
        IJobEscrow.Status s = _status(jobId);
        if (s == IJobEscrow.Status.SUBMITTED && vm.getBlockTimestamp() < q.reviewDeadline && path % 3 != 0) {
            _settle(jobId, ev, path % 5 == 0 ? FedoraTypes.DECISION_REJECT : FedoraTypes.DECISION_ACCEPT);
        } else if (
            (s == IJobEscrow.Status.FUNDED && vm.getBlockTimestamp() >= q.deliveryDeadline)
                || (s == IJobEscrow.Status.SUBMITTED && vm.getBlockTimestamp() >= q.reviewDeadline)
        ) {
            escrow.expire(jobId);
        }
        _claimAll(jobId);
        if (uint8(_status(jobId)) >= uint8(IJobEscrow.Status.COMPLETED)) {
            assertEq(token.balanceOf(address(escrow)), 0, "terminal job leaves nothing behind");
            assertEq(escrow.totalLiabilities(), 0);
        } else {
            assertEq(token.balanceOf(address(escrow)), TOTAL);
            assertEq(escrow.totalLiabilities(), TOTAL);
        }
    }
}
