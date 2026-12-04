// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {FedoraBase} from "../utils/FedoraBase.sol";
import {IJobEscrow} from "../../src/interfaces/IJobEscrow.sol";
import {IFedoraVault} from "../../src/interfaces/IFedoraVault.sol";
import {FedoraTypes} from "../../src/lib/FedoraTypes.sol";
import {BlockableERC20, CallbackERC20, FeeOnTransferERC20, MockERC20} from "../mocks/MockTokens.sol";

/// @notice T-SC07: malicious callbacks, reentrancy, failed-transfer rollback.
contract ReentrancyTest is FedoraBase {
    function _deployToken() internal override returns (MockERC20) {
        return new CallbackERC20();
    }

    function _cb() internal view returns (CallbackERC20) {
        return CallbackERC20(address(token));
    }

    function test_SC07_reentrantClaimPaysOnce() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        _settle(jobId, ev, FedoraTypes.DECISION_ACCEPT);
        _cb().setHook(address(escrow), abi.encodeCall(IJobEscrow.claim, (jobId, provider)));
        escrow.claim(jobId, provider);
        assertFalse(_cb().lastHookOk(), "reentrant claim must fail");
        assertEq(
            bytes4(_cb().lastHookReturn()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector, "blocked by guard"
        );
        assertEq(token.balanceOf(provider), WORKER_FEE, "paid exactly once");
        assertEq(escrow.claimable(jobId, provider), 0);
    }

    function test_SC07_reentrantFundingDuringEscrowPullFails() public {
        FedoraTypes.Quote memory q1 = _quote(_nextJobId());
        FedoraTypes.Quote memory q2 = _quote(_nextJobId());
        bytes memory s1 = _signQuote(q1, providerPk);
        bytes memory s2 = _signQuote(q2, providerPk);
        _cb().setHook(address(vault), abi.encodeCall(IFedoraVault.fundJob, (q2, s2)));
        vm.prank(agent);
        vault.fundJob(q1, s1);
        assertFalse(_cb().lastHookOk(), "nested fundJob must fail");
        assertEq(uint8(_status(q1.jobId)), uint8(IJobEscrow.Status.FUNDED));
        assertEq(uint8(_status(q2.jobId)), uint8(IJobEscrow.Status.NONE));
        assertEq(vault.cumulativeReserved(MANDATE), TOTAL, "only one reservation counted");
    }

    function test_SC07_reentrantExpireDuringClaimCannotDoubleCredit() public {
        (bytes32 jobId, FedoraTypes.Quote memory q) = _fundNew();
        (bytes32 other, FedoraTypes.Quote memory q2) = _fundNew();
        vm.warp(q.deliveryDeadline);
        escrow.expire(jobId);
        _cb().setHook(address(escrow), abi.encodeCall(IJobEscrow.expire, (other)));
        escrow.claim(jobId, address(vault));
        assertFalse(_cb().lastHookOk(), "guard blocks nested expire");
        assertEq(uint8(_status(other)), uint8(IJobEscrow.Status.FUNDED), "unchanged by the attempt");
        assertEq(escrow.totalLiabilities(), q2.workerFee + q2.evaluatorFee + q2.platformFee);
    }
}

/// @notice T-SC07: a beneficiary that cannot receive keeps its credit; nobody else is blocked.
contract FailedTransferTest is FedoraBase {
    function _deployToken() internal override returns (MockERC20) {
        return new BlockableERC20();
    }

    function test_SC07_failedTransferRollsBackClaim() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        _settle(jobId, ev, FedoraTypes.DECISION_ACCEPT);
        BlockableERC20(address(token)).setBlocked(provider, true);

        vm.expectRevert(abi.encodeWithSelector(BlockableERC20.Blocked.selector, provider));
        escrow.claim(jobId, provider);
        assertEq(escrow.claimable(jobId, provider), WORKER_FEE, "credit preserved");
        assertEq(escrow.totalLiabilities(), TOTAL);

        escrow.claim(jobId, evaluator);
        escrow.claim(jobId, platform);
        assertEq(token.balanceOf(evaluator), EVALUATOR_FEE);
        assertEq(token.balanceOf(platform), PLATFORM_FEE);

        BlockableERC20(address(token)).setBlocked(provider, false);
        escrow.claim(jobId, provider); // retryable once the token allows it
        assertEq(token.balanceOf(provider), WORKER_FEE);
        assertEq(escrow.totalLiabilities(), 0);
    }
}

/// @notice T-SC08: wrong token, unexpected balance delta, allowance handling.
contract TokenBehaviourTest is FedoraBase {
    function _deployToken() internal override returns (MockERC20) {
        return new FeeOnTransferERC20();
    }

    function test_SC08_feeOnTransferDepositRejected() public {
        FeeOnTransferERC20(address(token)).setFee(true);
        token.mint(owner, UNIT);
        vm.startPrank(owner);
        token.approve(address(vault), UNIT);
        vm.expectRevert(abi.encodeWithSelector(IFedoraVault.UnexpectedBalanceDelta.selector, UNIT, UNIT - UNIT / 100));
        vault.deposit(UNIT);
        vm.stopPrank();
    }

    function test_SC08_feeOnTransferFundingRejectedAtomically() public {
        FeeOnTransferERC20(address(token)).setFee(true);
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        bytes memory sig = _signQuote(q, providerPk);
        uint256 vaultBefore = token.balanceOf(address(vault));
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(IJobEscrow.UnexpectedBalanceDelta.selector, TOTAL, TOTAL - TOTAL / 100));
        vault.fundJob(q, sig);
        assertEq(token.balanceOf(address(vault)), vaultBefore, "nothing moved");
        assertEq(vault.cumulativeReserved(MANDATE), 0, "counters rolled back");
        assertEq(token.allowance(address(vault), address(escrow)), 0);
        assertEq(uint8(_status(q.jobId)), uint8(IJobEscrow.Status.NONE));
    }

    function test_SC08_wrongTokenInQuoteRejected() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        q.token = address(new MockERC20());
        bytes memory sig = _signQuote(q, providerPk);
        vm.prank(agent);
        vm.expectRevert(IFedoraVault.WrongToken.selector);
        vault.fundJob(q, sig);
    }

    function test_SC08_allowanceIsExactAndReset() public {
        _fundNew();
        assertEq(token.allowance(address(vault), address(escrow)), 0);
        _fundNew();
        assertEq(token.allowance(address(vault), address(escrow)), 0);
    }
}
