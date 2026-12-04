// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {FedoraBase} from "../utils/FedoraBase.sol";
import {IJobEscrow} from "../../src/interfaces/IJobEscrow.sol";
import {IFedoraVault} from "../../src/interfaces/IFedoraVault.sol";
import {IVaultFactory} from "../../src/interfaces/IVaultFactory.sol";
import {FedoraVault} from "../../src/FedoraVault.sol";
import {JobEscrow} from "../../src/JobEscrow.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {FedoraTypes} from "../../src/lib/FedoraTypes.sol";

/// @notice T-SC05 (caller/signature/domain/evidence/job mismatch), T-SC06 (caps, revocation, validity),
///         T-SC10 (owner withdrawal and surplus), plus deployment and binding rules.
contract AuthorizationTest is FedoraBase {
    function _fundAs(FedoraTypes.Quote memory q, bytes memory sig, address caller) internal {
        vm.prank(caller);
        vault.fundJob(q, sig);
    }

    function _expectFundRevert(FedoraTypes.Quote memory q, bytes memory err) internal {
        bytes memory sig = _signQuote(q, providerPk);
        vm.prank(agent);
        vm.expectRevert(err);
        vault.fundJob(q, sig);
    }

    // ================================================================ T-SC05 funding authorization

    function test_SC05_strangerCannotFund() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        bytes memory sig = _signQuote(q, providerPk);
        vm.prank(stranger);
        vm.expectRevert(IFedoraVault.NotAuthorizedCaller.selector);
        vault.fundJob(q, sig);
    }

    function test_SC05_quoteSignedByWrongKeyRejected() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        (, uint256 imposterPk) = makeAddrAndKey("imposter");
        bytes memory sig = _signQuote(q, imposterPk);
        vm.prank(agent);
        vm.expectRevert(IFedoraVault.BadProviderSignature.selector);
        vault.fundJob(q, sig);
    }

    function test_SC05_tamperedQuoteFieldRejected() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        bytes memory sig = _signQuote(q, providerPk);
        q.workerFee += 1; // e.g. an agent or relayer trying to raise the provider fee after signing
        vm.prank(agent);
        vm.expectRevert(IFedoraVault.BadProviderSignature.selector);
        vault.fundJob(q, sig);
    }

    function test_SC05_signatureFromOtherChainRejected() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        bytes32 d = FedoraTypes.digest(FedoraTypes.domainSeparator(block.chainid + 1, q.vault), FedoraTypes.hashQuote(q));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(providerPk, d);
        vm.prank(agent);
        vm.expectRevert(IFedoraVault.BadProviderSignature.selector);
        vault.fundJob(q, abi.encodePacked(r, s, v));
    }

    function test_SC05_signatureForOtherVaultDomainRejected() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        bytes32 d = FedoraTypes.digest(FedoraTypes.domainSeparator(block.chainid, stranger), FedoraTypes.hashQuote(q));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(providerPk, d);
        vm.prank(agent);
        vm.expectRevert(IFedoraVault.BadProviderSignature.selector);
        vault.fundJob(q, abi.encodePacked(r, s, v));
    }

    function test_SC05_highSSignatureRejected() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        bytes32 d = FedoraTypes.digest(vault.domainSeparator(), FedoraTypes.hashQuote(q));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(providerPk, d);
        uint256 n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;
        bytes32 highS = bytes32(n - uint256(s));
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(ECDSA.ECDSAInvalidSignatureS.selector, highS));
        vault.fundJob(q, abi.encodePacked(r, highS, v == 27 ? uint8(28) : uint8(27)));
    }

    function test_SC05_quoteForOtherVaultRejected() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        q.vault = stranger;
        _expectFundRevert(q, abi.encodeWithSelector(IFedoraVault.WrongVault.selector));
    }

    function test_SC05_untupledProviderRejected() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        q.serviceVersionHash = keccak256("other service version");
        _expectFundRevert(q, abi.encodeWithSelector(IFedoraVault.TupleNotAllowed.selector));
    }

    function test_SC05_disallowedTupleRejected() public {
        vm.prank(owner);
        vault.setAllowed(MANDATE, SERVICE, provider, evaluator, false);
        _expectFundRevert(_quote(_nextJobId()), abi.encodeWithSelector(IFedoraVault.TupleNotAllowed.selector));
    }

    function test_SC05_unknownMandateRejected() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        q.mandateId = keccak256("no such mandate");
        _expectFundRevert(q, abi.encodeWithSelector(IFedoraVault.UnknownMandate.selector));
    }

    function test_SC05_platformMismatchRejectedByEscrow() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        q.platform = stranger;
        _expectFundRevert(q, abi.encodeWithSelector(IJobEscrow.WrongPlatform.selector));
    }

    function test_SC05_evaluatorEqualsPlatformRejected() public {
        vm.prank(owner);
        vault.setAllowed(MANDATE, SERVICE, provider, platform, true);
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        q.evaluator = platform;
        _expectFundRevert(q, abi.encodeWithSelector(IJobEscrow.InvalidParties.selector));
    }

    function test_SC05_providerEqualsEvaluatorCannotBeApproved() public {
        vm.prank(owner);
        vm.expectRevert(IFedoraVault.InvalidTuple.selector);
        vault.setAllowed(MANDATE, SERVICE, provider, provider, true);
    }

    // ================================================================ T-SC05 escrow actions

    function test_SC05_onlyProviderSubmits() public {
        (bytes32 jobId,) = _fundNew();
        vm.prank(stranger);
        vm.expectRevert(IJobEscrow.NotProvider.selector);
        escrow.submit(jobId, keccak256("ev"));
        vm.prank(provider);
        vm.expectRevert(IJobEscrow.ZeroEvidence.selector);
        escrow.submit(jobId, bytes32(0));
    }

    function test_SC05_verdictFromNonEvaluatorRejected() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        FedoraTypes.Verdict memory v = _verdict(jobId, ev, FedoraTypes.DECISION_ACCEPT);
        bytes memory sig = _signVerdict(v, providerPk, address(escrow)); // provider tries to self-approve
        vm.expectRevert(abi.encodeWithSelector(IJobEscrow.NotEvaluator.selector, provider));
        escrow.settle(jobId, v, sig);
    }

    function test_SC05_verdictForOtherEscrowDomainRejected() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        FedoraTypes.Verdict memory v = _verdict(jobId, ev, FedoraTypes.DECISION_ACCEPT);
        bytes memory sig = _signVerdict(v, evaluatorPk, stranger);
        vm.expectPartialRevert(IJobEscrow.NotEvaluator.selector);
        escrow.settle(jobId, v, sig);
    }

    function test_SC05_verdictEvidenceOrJobMismatchRejected() public {
        (bytes32 jobId,) = _fundAndSubmit();
        FedoraTypes.Verdict memory v = _verdict(jobId, keccak256("different evidence"), FedoraTypes.DECISION_ACCEPT);
        bytes memory sig = _signVerdict(v, evaluatorPk, address(escrow));
        vm.expectRevert(IJobEscrow.VerdictMismatch.selector);
        escrow.settle(jobId, v, sig);

        (bytes32 otherJob, bytes32 otherEv) = _fundAndSubmit();
        FedoraTypes.Verdict memory forOther = _verdict(otherJob, otherEv, FedoraTypes.DECISION_ACCEPT);
        bytes memory otherSig = _signVerdict(forOther, evaluatorPk, address(escrow));
        vm.expectRevert(IJobEscrow.VerdictMismatch.selector);
        escrow.settle(jobId, forOther, otherSig); // replaying another job's verdict
    }

    function test_SC05_inconclusiveOrUnknownDecisionRejected() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        for (uint8 d = 0; d < 5; d += 3) {
            FedoraTypes.Verdict memory v = _verdict(jobId, ev, d);
            bytes memory sig = _signVerdict(v, evaluatorPk, address(escrow));
            vm.expectRevert(abi.encodeWithSelector(IJobEscrow.InvalidDecision.selector, d));
            escrow.settle(jobId, v, sig);
        }
    }

    function test_SC05_escrowAcceptsOnlyRegisteredVaults() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        q.vault = stranger;
        vm.prank(stranger);
        vm.expectRevert(IJobEscrow.NotRegisteredVault.selector);
        escrow.createFunded(q);
        // A registered vault cannot create jobs on behalf of a different vault either.
        q.vault = address(vault);
        vm.prank(stranger);
        vm.expectRevert(IJobEscrow.NotRegisteredVault.selector);
        escrow.createFunded(q);
    }

    // ================================================================ T-SC06 caps and validity

    function test_SC06_perJobCap() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        q.workerFee = PER_JOB_CAP - EVALUATOR_FEE - PLATFORM_FEE + 1;
        _expectFundRevert(q, abi.encodeWithSelector(IFedoraVault.PerJobCapExceeded.selector));
        q.workerFee -= 1;
        bytes memory sig = _signQuote(q, providerPk);
        _fundAs(q, sig, agent); // exactly at the cap is allowed
    }

    function test_SC06_dailyCapAndUtcBoundary() public {
        // Put the clock 10 minutes before a UTC midnight.
        uint256 midnight = (vm.getBlockTimestamp() / 1 days + 1) * 1 days;
        vm.warp(midnight - 10 minutes);
        for (uint256 i; i < 5; ++i) {
            _fundNew(); // 5 x 2 tUSD8 = 10 tUSD8, exactly the daily cap
        }
        _expectFundRevert(_quote(_nextJobId()), abi.encodeWithSelector(IFedoraVault.DailyCapExceeded.selector));
        vm.warp(midnight - 1);
        _expectFundRevert(_quote(_nextJobId()), abi.encodeWithSelector(IFedoraVault.DailyCapExceeded.selector));
        vm.warp(midnight); // new UTC day bucket, not a rolling window
        _fundNew();
        assertEq(vault.dailyReserved(MANDATE, midnight / 1 days), TOTAL);
    }

    function test_SC06_totalCapAcrossDays() public {
        for (uint256 day; day < 2; ++day) {
            for (uint256 i; i < 5; ++i) {
                _fundNew();
            }
            vm.warp(vm.getBlockTimestamp() + 1 days);
        }
        assertEq(vault.cumulativeReserved(MANDATE), TOTAL_CAP);
        _expectFundRevert(_quote(_nextJobId()), abi.encodeWithSelector(IFedoraVault.TotalCapExceeded.selector));
    }

    function test_SC06_refundsDoNotRestoreAuthority() public {
        (bytes32 jobId, FedoraTypes.Quote memory q) = _fundNew();
        vm.warp(q.deliveryDeadline);
        escrow.expire(jobId);
        escrow.claim(jobId, address(vault));
        assertEq(vault.cumulativeReserved(MANDATE), TOTAL, "gross reservation still counted");
        assertEq(vault.dailyReserved(MANDATE, START / 1 days), TOTAL);
    }

    function test_SC06_concurrentReservationsCannotExceedCap() public {
        for (uint256 i; i < 4; ++i) {
            _fundNew();
        }
        // Two more jobs in the same block: the first fits (10 tUSD8), the second exceeds the daily cap.
        FedoraTypes.Quote memory a = _quote(_nextJobId());
        FedoraTypes.Quote memory b = _quote(_nextJobId());
        bytes memory sa = _signQuote(a, providerPk);
        bytes memory sb = _signQuote(b, providerPk);
        _fundAs(a, sa, agent);
        vm.prank(owner);
        vm.expectRevert(IFedoraVault.DailyCapExceeded.selector);
        vault.fundJob(b, sb);
    }

    function test_SC06_revocationBlocksNewFundingButNotActiveJobs() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        vm.expectEmit(address(vault));
        emit IFedoraVault.MandateRevoked(MANDATE);
        vm.prank(owner);
        vault.revokeMandate(MANDATE);
        _expectFundRevert(_quote(_nextJobId()), abi.encodeWithSelector(IFedoraVault.MandateInactive.selector));
        _settle(jobId, ev, FedoraTypes.DECISION_ACCEPT); // already-funded obligations continue
        assertEq(uint8(_status(jobId)), uint8(IJobEscrow.Status.COMPLETED));
    }

    function test_SC06_validityWindow() public {
        vm.warp(START + 30 days);
        _expectFundRevert(_quote(_nextJobId()), abi.encodeWithSelector(IFedoraVault.OutsideValidityWindow.selector));
        bytes32 future = keccak256("future mandate");
        IFedoraVault.MandateParams memory p = _mandateParams();
        p.validFrom = uint64(vm.getBlockTimestamp() + 1 hours);
        p.validUntil = uint64(vm.getBlockTimestamp() + 2 hours);
        vm.startPrank(owner);
        vault.createMandate(future, p);
        vault.setAllowed(future, SERVICE, provider, evaluator, true);
        vm.stopPrank();
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        q.mandateId = future;
        _expectFundRevert(q, abi.encodeWithSelector(IFedoraVault.OutsideValidityWindow.selector));
    }

    function test_SC06_jobDurationBoundedByMandate() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        q.reviewDeadline = uint64(vm.getBlockTimestamp() + MAX_JOB_DURATION + 1);
        _expectFundRevert(q, abi.encodeWithSelector(IFedoraVault.InvalidDeadlines.selector));
        q.reviewDeadline = q.deliveryDeadline; // review must be strictly after delivery
        _expectFundRevert(q, abi.encodeWithSelector(IFedoraVault.InvalidDeadlines.selector));
    }

    function test_SC06_zeroAndOverflowTotals() public {
        FedoraTypes.Quote memory q = _quote(_nextJobId());
        q.workerFee = 0;
        q.evaluatorFee = 0;
        q.platformFee = 0;
        _expectFundRevert(q, abi.encodeWithSelector(IFedoraVault.ZeroTotal.selector));
        q.workerFee = type(uint256).max;
        q.evaluatorFee = 1;
        bytes memory sig = _signQuote(q, providerPk);
        vm.prank(agent);
        vm.expectRevert(); // arithmetic overflow panic; never wraps
        vault.fundJob(q, sig);
    }

    function test_SC06_insufficientVaultBalance() public {
        uint256 leaveOne = token.balanceOf(address(vault)) - 1; // evaluate before prank
        vm.prank(owner);
        vault.withdrawAvailable(leaveOne);
        _expectFundRevert(_quote(_nextJobId()), abi.encodeWithSelector(IFedoraVault.InsufficientBalance.selector));
    }

    function test_SC06_mandateValidation() public {
        IFedoraVault.MandateParams memory p = _mandateParams();
        vm.startPrank(owner);
        vm.expectRevert(IFedoraVault.MandateExists.selector);
        vault.createMandate(MANDATE, p);
        vm.expectRevert(IFedoraVault.InvalidMandate.selector);
        vault.createMandate(bytes32(0), p);
        p.perJobCap = p.dailyCap + 1;
        vm.expectRevert(IFedoraVault.InvalidMandate.selector);
        vault.createMandate(keccak256("m2"), p);
        p = _mandateParams();
        p.validUntil = p.validFrom;
        vm.expectRevert(IFedoraVault.InvalidMandate.selector);
        vault.createMandate(keccak256("m3"), p);
        p = _mandateParams();
        p.agent = address(0);
        vm.expectRevert(IFedoraVault.ZeroAddress.selector);
        vault.createMandate(keccak256("m4"), p);
        vm.stopPrank();
    }

    function test_SC06_onlyOwnerManagesMandates() public {
        IFedoraVault.MandateParams memory p = _mandateParams();
        vm.startPrank(agent); // the agent can never widen its own authority
        vm.expectRevert(IFedoraVault.NotOwner.selector);
        vault.createMandate(keccak256("agent-made"), p);
        vm.expectRevert(IFedoraVault.NotOwner.selector);
        vault.setAllowed(MANDATE, keccak256("x"), provider, evaluator, true);
        vm.expectRevert(IFedoraVault.NotOwner.selector);
        vault.revokeMandate(MANDATE);
        vm.expectRevert(IFedoraVault.NotOwner.selector);
        vault.withdrawAvailable(1);
        vm.stopPrank();
    }

    // ================================================================ T-SC10 owner withdrawal and surplus

    function test_SC10_ownerWithdrawalCannotTouchEscrow() public {
        _fundNew();
        uint256 available = token.balanceOf(address(vault));
        assertEq(vault.availableBalance(), available);
        vm.prank(owner);
        vm.expectRevert(IFedoraVault.InsufficientBalance.selector);
        vault.withdrawAvailable(available + 1);
        vm.prank(owner);
        vault.withdrawAvailable(available);
        assertEq(token.balanceOf(owner), available);
        assertEq(token.balanceOf(address(escrow)), TOTAL, "escrowed funds untouched");
    }

    function test_SC10_withdrawalAlwaysGoesToOwner() public {
        vm.prank(owner);
        vault.withdrawAvailable(UNIT);
        assertEq(token.balanceOf(owner), UNIT);
        assertEq(vault.owner(), owner);
    }

    function test_SC10_directTransfersToEscrowAreNotClaimable() public {
        (bytes32 jobId,) = _fundNew();
        token.mint(address(escrow), 5 * UNIT); // unsolicited transfer
        assertEq(escrow.totalLiabilities(), TOTAL, "surplus is not an obligation");
        assertEq(escrow.claimable(jobId, stranger), 0);
        vm.expectRevert(IJobEscrow.NothingToClaim.selector);
        escrow.claim(jobId, stranger);
        assertGe(token.balanceOf(address(escrow)), escrow.totalLiabilities());
    }

    function test_SC10_depositIsOwnerOnlyAndExact() public {
        token.mint(stranger, UNIT);
        vm.startPrank(stranger);
        token.approve(address(vault), UNIT);
        vm.expectRevert(IFedoraVault.NotOwner.selector);
        vault.deposit(UNIT);
        vm.stopPrank();
        vm.prank(owner);
        vm.expectRevert(IFedoraVault.ZeroAmount.selector);
        vault.deposit(0);
    }

    // ================================================================ deployment and binding (ADR-001)

    function test_factoryBindingIsOneTimeAndDeployerOnly() public {
        vm.startPrank(deployer);
        JobEscrow e = new JobEscrow(address(token), platform);
        VaultFactory f = new VaultFactory(address(token), address(e));
        vm.stopPrank();

        vm.prank(stranger);
        vm.expectRevert(IJobEscrow.NotDeployer.selector);
        e.bindFactory(address(f));

        VaultFactory wrong = new VaultFactory(address(token), address(escrow));
        vm.prank(deployer);
        vm.expectRevert(IJobEscrow.FactoryMismatch.selector);
        e.bindFactory(address(wrong));

        vm.prank(deployer);
        e.bindFactory(address(f));
        vm.prank(deployer);
        vm.expectRevert(IJobEscrow.FactoryAlreadyBound.selector);
        e.bindFactory(address(f));
    }

    function test_unboundEscrowCannotFund() public {
        vm.startPrank(deployer);
        JobEscrow e = new JobEscrow(address(token), platform);
        VaultFactory f = new VaultFactory(address(token), address(e));
        vm.stopPrank();
        factory = f;
        escrow = e;
        FedoraVault v = _createVault(stranger);
        token.mint(stranger, 10 * UNIT);
        vm.startPrank(stranger);
        token.approve(address(v), 10 * UNIT);
        v.deposit(10 * UNIT);
        IFedoraVault.MandateParams memory p = _mandateParams();
        v.createMandate(MANDATE, p);
        v.setAllowed(MANDATE, SERVICE, provider, evaluator, true);
        vm.stopPrank();
        FedoraTypes.Quote memory q = _quoteFor(v, _nextJobId());
        bytes memory sig = _signQuote(q, providerPk);
        vm.prank(agent);
        vm.expectRevert(IJobEscrow.FactoryNotBound.selector);
        v.fundJob(q, sig);
    }

    function test_factoryOneVaultPerOwnerAtPredictedAddress() public {
        address predicted = factory.predictVault(stranger);
        vm.expectEmit(address(factory));
        emit IVaultFactory.VaultCreated(stranger, predicted);
        FedoraVault v = _createVault(stranger);
        assertEq(address(v), predicted);
        assertTrue(factory.isVault(address(v)));
        assertEq(factory.vaultOf(stranger), address(v));
        assertEq(v.owner(), stranger);
        assertEq(v.escrow(), address(escrow));
        assertEq(v.factory(), address(factory));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(IVaultFactory.VaultExists.selector, address(v)));
        factory.createVault();
    }

    function test_constructorsRejectZeroAndMismatch() public {
        vm.expectRevert(IJobEscrow.ZeroAddress.selector);
        new JobEscrow(address(0), platform);
        vm.expectRevert(IJobEscrow.ZeroAddress.selector);
        new JobEscrow(address(token), address(0));
        vm.expectRevert(IVaultFactory.EscrowTokenMismatch.selector);
        new VaultFactory(address(0xBEEF), address(escrow));
    }

    function test_statusEnumMatchesTypeScript() public pure {
        // packages/domain/src/states.ts OnChainJobStatus
        assertEq(uint8(IJobEscrow.Status.NONE), 0);
        assertEq(uint8(IJobEscrow.Status.FUNDED), 1);
        assertEq(uint8(IJobEscrow.Status.SUBMITTED), 2);
        assertEq(uint8(IJobEscrow.Status.COMPLETED), 3);
        assertEq(uint8(IJobEscrow.Status.REJECTED), 4);
        assertEq(uint8(IJobEscrow.Status.EXPIRED), 5);
    }
}
