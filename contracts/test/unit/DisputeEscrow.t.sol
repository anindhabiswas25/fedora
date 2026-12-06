// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {DisputeEscrow} from "../../src/DisputeEscrow.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {FedoraVault} from "../../src/FedoraVault.sol";
import {IFedoraVault} from "../../src/interfaces/IFedoraVault.sol";
import {IDisputeEscrow} from "../../src/interfaces/IDisputeEscrow.sol";
import {FedoraTypes} from "../../src/lib/FedoraTypes.sol";
import {BlockableERC20, MockERC20} from "../mocks/MockTokens.sol";

/// @notice Settlement mode "dispute-v1" (ADR-006): dispute paths, the PRD v2 §18.4 cases and B-01..B-07,
///         with FedoraVault and VaultFactory reused unchanged.
contract DisputeEscrowTest is Test {
    uint256 internal constant WORKER_FEE = 1_600_000;
    uint256 internal constant EVALUATOR_FEE = 250_000;
    uint256 internal constant PLATFORM_FEE = 150_000;
    uint256 internal constant TOTAL = 2_000_000;
    uint64 internal constant CHALLENGE = 1 days;
    uint64 internal constant RESOLUTION = 3 days;
    uint64 internal constant START = 1_796_299_000;
    bytes32 internal constant MANDATE = keccak256("mandate-1");
    bytes32 internal constant SERVICE = keccak256("svc@1.0.0");

    BlockableERC20 internal token;
    DisputeEscrow internal escrow;
    VaultFactory internal factory;
    FedoraVault internal vault;

    address internal deployer = makeAddr("deployer");
    address internal platform = makeAddr("platform");
    address internal stranger = makeAddr("stranger");
    address internal owner;
    uint256 internal ownerPk;
    address internal agent;
    address internal provider;
    uint256 internal providerPk;
    address internal evaluator;
    uint256 internal evaluatorPk;
    address internal arbitrator;
    uint256 internal arbitratorPk;
    uint256 internal nonce;

    function setUp() public {
        vm.warp(START);
        (owner, ownerPk) = makeAddrAndKey("owner");
        (agent,) = makeAddrAndKey("agent");
        (provider, providerPk) = makeAddrAndKey("provider");
        (evaluator, evaluatorPk) = makeAddrAndKey("evaluator");
        (arbitrator, arbitratorPk) = makeAddrAndKey("arbitrator");
        token = new BlockableERC20();
        vm.startPrank(deployer);
        escrow = new DisputeEscrow(address(token), platform, arbitrator, CHALLENGE, RESOLUTION);
        factory = new VaultFactory(address(token), address(escrow));
        escrow.bindFactory(address(factory));
        vm.stopPrank();
        vm.prank(owner);
        vault = FedoraVault(factory.createVault());
        token.mint(owner, 100e6);
        vm.startPrank(owner);
        token.approve(address(vault), 100e6);
        vault.deposit(100e6);
        vault.createMandate(
            MANDATE,
            IFedoraVault.MandateParams({
                agent: agent,
                validFrom: START,
                validUntil: START + 30 days,
                maxJobDuration: 1 hours,
                totalCap: 20e6,
                dailyCap: 10e6,
                perJobCap: 3e6
            })
        );
        vault.setAllowed(MANDATE, SERVICE, provider, evaluator, true);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- helpers

    function _quote(bytes32 jobId) internal view returns (FedoraTypes.Quote memory) {
        return FedoraTypes.Quote({
            jobId: jobId,
            vault: address(vault),
            mandateId: MANDATE,
            provider: provider,
            evaluator: evaluator,
            platform: platform,
            token: address(token),
            serviceVersionHash: SERVICE,
            termsHash: keccak256("terms"),
            workerFee: WORKER_FEE,
            evaluatorFee: EVALUATOR_FEE,
            platformFee: PLATFORM_FEE,
            quoteExpiry: uint64(vm.getBlockTimestamp() + 120),
            deliveryDeadline: uint64(vm.getBlockTimestamp() + 300),
            reviewDeadline: uint64(vm.getBlockTimestamp() + 600)
        });
    }

    function _sign(uint256 pk, bytes32 separator, bytes32 structHash) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, FedoraTypes.digest(separator, structHash));
        return abi.encodePacked(r, s, v);
    }

    function _fund(FedoraTypes.Quote memory q) internal {
        bytes memory sig = _sign(providerPk, vault.domainSeparator(), FedoraTypes.hashQuote(q));
        vm.prank(agent);
        vault.fundJob(q, sig);
    }

    function _fundAndSubmit() internal returns (bytes32 jobId, bytes32 ev) {
        jobId = keccak256(abi.encode("job", ++nonce));
        _fund(_quote(jobId));
        ev = keccak256(abi.encode("evidence", jobId));
        vm.prank(provider);
        escrow.submit(jobId, ev);
    }

    function _verdict(bytes32 jobId, bytes32 ev, uint8 decision)
        internal
        view
        returns (FedoraTypes.Verdict memory)
    {
        return FedoraTypes.Verdict({
            jobId: jobId,
            evidenceHash: ev,
            decision: decision,
            reasonHash: keccak256(abi.encode("reason", decision)),
            validUntil: uint64(vm.getBlockTimestamp() + 300)
        });
    }

    function _settle(bytes32 jobId, bytes32 ev, uint8 decision) internal {
        FedoraTypes.Verdict memory v = _verdict(jobId, ev, decision);
        bytes memory sig = _sign(evaluatorPk, escrow.domainSeparator(), FedoraTypes.hashVerdict(v));
        vm.prank(stranger);
        escrow.settle(jobId, v, sig);
    }

    function _resolution(bytes32 jobId, bytes32 ev, uint8 decision)
        internal
        view
        returns (IDisputeEscrow.Resolution memory)
    {
        return IDisputeEscrow.Resolution({
            jobId: jobId,
            evidenceHash: ev,
            decision: decision,
            reasonHash: keccak256(abi.encode("ruling", decision)),
            validUntil: uint64(vm.getBlockTimestamp() + 1 days)
        });
    }

    function _resolve(bytes32 jobId, bytes32 ev, uint8 decision, uint256 pk) internal {
        IDisputeEscrow.Resolution memory r = _resolution(jobId, ev, decision);
        bytes memory sig = _sign(pk, escrow.domainSeparator(), escrow.hashResolution(r));
        vm.prank(stranger);
        escrow.resolve(jobId, r, sig);
    }

    function _status(bytes32 jobId) internal view returns (IDisputeEscrow.Status) {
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

    uint8 internal constant ACCEPT = 1;
    uint8 internal constant REJECT = 2;

    // ---------------------------------------------------------------- lifecycle without a dispute

    function test_verdictIsOnlyAProposalUntilTheWindowCloses() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        _settle(jobId, ev, ACCEPT);
        assertEq(uint8(_status(jobId)), uint8(IDisputeEscrow.Status.DECIDED));
        assertEq(escrow.claimable(jobId, provider), 0, "nothing credited during the challenge window");
        vm.expectRevert(IDisputeEscrow.NotFinalizable.selector);
        escrow.finalize(jobId);
        vm.warp(vm.getBlockTimestamp() + CHALLENGE - 1);
        vm.expectRevert(IDisputeEscrow.NotFinalizable.selector);
        escrow.finalize(jobId);
        vm.warp(vm.getBlockTimestamp() + 1);
        vm.prank(stranger);
        escrow.finalize(jobId); // buyer never responded: the proposal stands
        assertEq(uint8(_status(jobId)), uint8(IDisputeEscrow.Status.COMPLETED));
        assertEq(escrow.claimable(jobId, provider), WORKER_FEE);
        assertEq(escrow.claimable(jobId, evaluator), EVALUATOR_FEE);
        assertEq(escrow.claimable(jobId, platform), PLATFORM_FEE);
    }

    function test_undisputedRejectPaysEvaluatorAndRefundsRest() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        _settle(jobId, ev, REJECT);
        vm.warp(vm.getBlockTimestamp() + CHALLENGE);
        escrow.finalize(jobId);
        assertEq(uint8(_status(jobId)), uint8(IDisputeEscrow.Status.REJECTED));
        assertEq(escrow.claimable(jobId, evaluator), EVALUATOR_FEE);
        assertEq(escrow.claimable(jobId, address(vault)), WORKER_FEE + PLATFORM_FEE);
    }

    // ---------------------------------------------------------------- disputes (PRD v2 §18.4)

    function test_providerAppealOfRejectIsResolvedAcceptByArbitrator() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        _settle(jobId, ev, REJECT);
        vm.prank(provider);
        escrow.dispute(jobId, keccak256("the hidden test was not in the agreement"));
        assertEq(uint8(_status(jobId)), uint8(IDisputeEscrow.Status.DISPUTED));
        _resolve(jobId, ev, ACCEPT, arbitratorPk);
        assertEq(uint8(_status(jobId)), uint8(IDisputeEscrow.Status.COMPLETED));
        uint256 before = token.balanceOf(provider);
        _claimAll(jobId);
        assertEq(token.balanceOf(provider) - before, WORKER_FEE);
    }

    function test_buyerDisputesAcceptAndArbitratorRejects() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        _settle(jobId, ev, ACCEPT);
        vm.prank(owner);
        escrow.dispute(jobId, keccak256("the report misses section 3"));
        _resolve(jobId, ev, REJECT, arbitratorPk);
        assertEq(uint8(_status(jobId)), uint8(IDisputeEscrow.Status.REJECTED));
        assertEq(escrow.claimable(jobId, address(vault)), WORKER_FEE + PLATFORM_FEE);
        assertEq(escrow.claimable(jobId, evaluator), EVALUATOR_FEE, "evaluator paid whatever the outcome");
    }

    function test_onlyThePartyTheProposalGoesAgainstMayDispute() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        _settle(jobId, ev, ACCEPT);
        address[4] memory notAllowed = [provider, agent, stranger, arbitrator];
        for (uint256 i; i < notAllowed.length; ++i) {
            vm.prank(notAllowed[i]);
            vm.expectRevert(IDisputeEscrow.NotDisputant.selector);
            escrow.dispute(jobId, keccak256("x"));
        }
        (bytes32 j2, bytes32 ev2) = _fundAndSubmit();
        _settle(j2, ev2, REJECT);
        vm.prank(owner);
        vm.expectRevert(IDisputeEscrow.NotDisputant.selector);
        escrow.dispute(j2, keccak256("x"));
    }

    function test_duplicateDisputeAndLateDisputeRevert() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        _settle(jobId, ev, ACCEPT);
        vm.prank(owner);
        escrow.dispute(jobId, keccak256("a"));
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(IDisputeEscrow.InvalidStatus.selector, IDisputeEscrow.Status.DISPUTED)
        );
        escrow.dispute(jobId, keccak256("b"));

        (bytes32 j2, bytes32 ev2) = _fundAndSubmit();
        _settle(j2, ev2, ACCEPT);
        vm.warp(vm.getBlockTimestamp() + CHALLENGE);
        vm.prank(owner);
        vm.expectRevert(IDisputeEscrow.DeadlinePassed.selector);
        escrow.dispute(j2, keccak256("late"));
    }

    function test_unresolvedDisputeFallsBackToTheEvaluatorsVerdict() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        _settle(jobId, ev, ACCEPT);
        vm.prank(owner);
        escrow.dispute(jobId, keccak256("disputed"));
        vm.warp(vm.getBlockTimestamp() + RESOLUTION);
        // A late resolution is refused; the predetermined fallback applies instead.
        IDisputeEscrow.Resolution memory r = _resolution(jobId, ev, REJECT);
        bytes memory sig = _sign(arbitratorPk, escrow.domainSeparator(), escrow.hashResolution(r));
        vm.expectRevert(IDisputeEscrow.DeadlinePassed.selector);
        escrow.resolve(jobId, r, sig);
        vm.prank(stranger);
        escrow.finalize(jobId);
        assertEq(uint8(_status(jobId)), uint8(IDisputeEscrow.Status.COMPLETED));
        assertEq(escrow.claimable(jobId, provider), WORKER_FEE);
    }

    function test_resolutionNeedsTheArbitratorsKeyAndTheCommittedEvidence() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        _settle(jobId, ev, REJECT);
        vm.prank(provider);
        escrow.dispute(jobId, keccak256("appeal"));
        // Not the arbitrator: the evaluator, the platform operator or anyone else.
        IDisputeEscrow.Resolution memory r = _resolution(jobId, ev, ACCEPT);
        bytes memory bySomeoneElse = _sign(evaluatorPk, escrow.domainSeparator(), escrow.hashResolution(r));
        vm.expectRevert(abi.encodeWithSelector(IDisputeEscrow.NotArbitrator.selector, evaluator));
        escrow.resolve(jobId, r, bySomeoneElse);
        // An evaluator Verdict signature is not a Resolution (distinct EIP-712 type).
        FedoraTypes.Verdict memory v = _verdict(jobId, ev, ACCEPT);
        bytes memory verdictSigByArbitrator =
            _sign(arbitratorPk, escrow.domainSeparator(), FedoraTypes.hashVerdict(v));
        vm.expectRevert();
        escrow.resolve(jobId, r, verdictSigByArbitrator);
        // Other evidence.
        IDisputeEscrow.Resolution memory other = _resolution(jobId, keccak256("other"), ACCEPT);
        bytes memory s2 = _sign(arbitratorPk, escrow.domainSeparator(), escrow.hashResolution(other));
        vm.expectRevert(IDisputeEscrow.VerdictMismatch.selector);
        escrow.resolve(jobId, other, s2);
        // An expired resolution.
        IDisputeEscrow.Resolution memory stale = _resolution(jobId, ev, ACCEPT);
        stale.validUntil = uint64(vm.getBlockTimestamp());
        bytes memory s3 = _sign(arbitratorPk, escrow.domainSeparator(), escrow.hashResolution(stale));
        vm.expectRevert(IDisputeEscrow.VerdictExpired.selector);
        escrow.resolve(jobId, stale, s3);
    }

    function test_arbitratorCannotBeAPartyToTheJob() public {
        vm.startPrank(owner);
        vault.setAllowed(MANDATE, SERVICE, provider, arbitrator, true);
        vault.setAllowed(MANDATE, SERVICE, arbitrator, evaluator, true);
        vm.stopPrank();
        FedoraTypes.Quote memory q = _quote(keccak256("arb-eval"));
        q.evaluator = arbitrator;
        bytes memory sig = _sign(providerPk, vault.domainSeparator(), FedoraTypes.hashQuote(q));
        vm.prank(agent);
        vm.expectRevert(IDisputeEscrow.InvalidParties.selector);
        vault.fundJob(q, sig);
        FedoraTypes.Quote memory q2 = _quote(keccak256("arb-prov"));
        q2.provider = arbitrator;
        bytes memory sig2 = _sign(arbitratorPk, vault.domainSeparator(), FedoraTypes.hashQuote(q2));
        vm.prank(agent);
        vm.expectRevert(IDisputeEscrow.InvalidParties.selector);
        vault.fundJob(q2, sig2);
    }

    function test_constructorRejectsBadConfiguration() public {
        vm.expectRevert(IDisputeEscrow.InvalidParties.selector);
        new DisputeEscrow(address(token), platform, platform, CHALLENGE, RESOLUTION);
        vm.expectRevert(IDisputeEscrow.InvalidWindows.selector);
        new DisputeEscrow(address(token), platform, arbitrator, 0, RESOLUTION);
        vm.expectRevert(IDisputeEscrow.InvalidWindows.selector);
        new DisputeEscrow(address(token), platform, arbitrator, CHALLENGE, 31 days);
    }

    // ---------------------------------------------------------------- B-01 .. B-07 on this version

    function test_B01_wrongTokenSignerOrDeadlineRejected() public {
        FedoraTypes.Quote memory q = _quote(keccak256("b01"));
        bytes memory badSig = _sign(evaluatorPk, vault.domainSeparator(), FedoraTypes.hashQuote(q));
        vm.prank(agent);
        vm.expectRevert(IFedoraVault.BadProviderSignature.selector);
        vault.fundJob(q, badSig);
        q.reviewDeadline = q.deliveryDeadline;
        bytes memory sig = _sign(providerPk, vault.domainSeparator(), FedoraTypes.hashQuote(q));
        vm.prank(agent);
        vm.expectRevert(IFedoraVault.InvalidDeadlines.selector);
        vault.fundJob(q, sig);
        // A verdict signed for another chain's domain does not verify here.
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        FedoraTypes.Verdict memory v = _verdict(jobId, ev, ACCEPT);
        bytes memory otherChain =
            _sign(evaluatorPk, FedoraTypes.domainSeparator(1, address(escrow)), FedoraTypes.hashVerdict(v));
        vm.expectRevert();
        escrow.settle(jobId, v, otherChain);
    }

    function test_B02_revokedMandateCannotFund() public {
        vm.prank(owner);
        vault.revokeMandate(MANDATE);
        FedoraTypes.Quote memory q = _quote(keccak256("b02"));
        bytes memory sig = _sign(providerPk, vault.domainSeparator(), FedoraTypes.hashQuote(q));
        vm.prank(agent);
        vm.expectRevert(IFedoraVault.MandateInactive.selector);
        vault.fundJob(q, sig);
    }

    function test_B03_capsCountGrossReservationsAcrossJobs() public {
        for (uint256 i; i < 5; ++i) {
            _fundAndSubmit(); // 5 x 2.0 = the 10.0 daily cap
        }
        FedoraTypes.Quote memory q = _quote(keccak256("b03"));
        bytes memory sig = _sign(providerPk, vault.domainSeparator(), FedoraTypes.hashQuote(q));
        vm.prank(agent);
        vm.expectRevert(IFedoraVault.DailyCapExceeded.selector);
        vault.fundJob(q, sig);
    }

    function test_B04_noReplayNoDoubleFinalizeNoDoubleClaim() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        FedoraTypes.Verdict memory v = _verdict(jobId, ev, ACCEPT);
        bytes memory sig = _sign(evaluatorPk, escrow.domainSeparator(), FedoraTypes.hashVerdict(v));
        escrow.settle(jobId, v, sig);
        vm.expectRevert(
            abi.encodeWithSelector(IDisputeEscrow.InvalidStatus.selector, IDisputeEscrow.Status.DECIDED)
        );
        escrow.settle(jobId, v, sig);
        vm.prank(owner);
        escrow.dispute(jobId, keccak256("d"));
        IDisputeEscrow.Resolution memory r = _resolution(jobId, ev, ACCEPT);
        bytes memory rs = _sign(arbitratorPk, escrow.domainSeparator(), escrow.hashResolution(r));
        escrow.resolve(jobId, r, rs);
        vm.expectRevert(
            abi.encodeWithSelector(IDisputeEscrow.InvalidStatus.selector, IDisputeEscrow.Status.COMPLETED)
        );
        escrow.resolve(jobId, r, rs);
        vm.expectRevert(
            abi.encodeWithSelector(IDisputeEscrow.InvalidStatus.selector, IDisputeEscrow.Status.COMPLETED)
        );
        escrow.finalize(jobId);
        vm.expectRevert(
            abi.encodeWithSelector(IDisputeEscrow.InvalidStatus.selector, IDisputeEscrow.Status.COMPLETED)
        );
        escrow.expire(jobId);
        escrow.claim(jobId, provider);
        vm.expectRevert(IDisputeEscrow.NothingToClaim.selector);
        escrow.claim(jobId, provider);
        // A verdict for one job never settles another.
        (bytes32 j2,) = _fundAndSubmit();
        vm.expectRevert(IDisputeEscrow.VerdictMismatch.selector);
        escrow.settle(j2, v, sig);
    }

    function test_B05_everyPathWorksWithTheApiOffline() public {
        // No delivery: anyone expires after the delivery deadline; anyone claims for the vault.
        bytes32 j1 = keccak256("b05-1");
        _fund(_quote(j1));
        vm.warp(vm.getBlockTimestamp() + 300);
        vm.prank(stranger);
        escrow.expire(j1);
        // No verdict: anyone expires after the review deadline.
        (bytes32 j2,) = _fundAndSubmit();
        vm.warp(vm.getBlockTimestamp() + 600);
        vm.prank(stranger);
        escrow.expire(j2);
        // A verdict but no relayer later: anyone finalizes after the window.
        (bytes32 j3, bytes32 ev3) = _fundAndSubmit();
        _settle(j3, ev3, ACCEPT);
        vm.expectRevert(
            abi.encodeWithSelector(IDisputeEscrow.InvalidStatus.selector, IDisputeEscrow.Status.DECIDED)
        );
        escrow.expire(j3); // a decided job never expires: it finalizes
        vm.warp(vm.getBlockTimestamp() + CHALLENGE);
        vm.prank(stranger);
        escrow.finalize(j3);
        uint256 vaultBefore = token.balanceOf(address(vault));
        _claimAll(j1);
        _claimAll(j2);
        _claimAll(j3);
        assertEq(token.balanceOf(address(vault)) - vaultBefore, 2 * TOTAL);
        assertEq(escrow.totalLiabilities(), 0);
    }

    function test_B06_failedTransferRevertsAndLeavesTheCreditClaimable() public {
        (bytes32 jobId, bytes32 ev) = _fundAndSubmit();
        _settle(jobId, ev, ACCEPT);
        vm.warp(vm.getBlockTimestamp() + CHALLENGE);
        escrow.finalize(jobId);
        token.setBlocked(provider, true);
        vm.expectRevert();
        escrow.claim(jobId, provider);
        assertEq(escrow.claimable(jobId, provider), WORKER_FEE, "no fake success");
        escrow.claim(jobId, evaluator); // other beneficiaries are unaffected
        token.setBlocked(provider, false);
        escrow.claim(jobId, provider);
        assertEq(escrow.claimable(jobId, provider), 0);
    }

    function test_B07_conservationAcrossAllEndings() public {
        uint256 before = token.balanceOf(address(escrow));
        (bytes32 a, bytes32 eva) = _fundAndSubmit();
        (bytes32 b, bytes32 evb) = _fundAndSubmit();
        (bytes32 c, bytes32 evc) = _fundAndSubmit();
        (bytes32 d,) = _fundAndSubmit();
        _settle(a, eva, ACCEPT);
        _settle(b, evb, REJECT);
        _settle(c, evc, ACCEPT);
        vm.prank(owner);
        escrow.dispute(c, keccak256("c"));
        _resolve(c, evc, REJECT, arbitratorPk);
        vm.warp(vm.getBlockTimestamp() + CHALLENGE);
        escrow.finalize(a);
        escrow.finalize(b);
        escrow.expire(d);
        bytes32[4] memory js = [a, b, c, d];
        for (uint256 i; i < 4; ++i) {
            uint256 credited = escrow.claimable(js[i], provider) + escrow.claimable(js[i], evaluator)
                + escrow.claimable(js[i], platform) + escrow.claimable(js[i], address(vault));
            assertEq(credited, TOTAL, "each job credits exactly its total");
            _claimAll(js[i]);
        }
        assertEq(escrow.totalLiabilities(), 0);
        assertEq(token.balanceOf(address(escrow)), before);
    }

    /// TypeScript and Solidity agree on the Resolution digest (packages/qday/test/settlement.test.ts).
    function test_resolutionDigestMatchesTheTypeScriptVector() public pure {
        IDisputeEscrow.Resolution memory r = IDisputeEscrow.Resolution({
            jobId: bytes32(0x1111111111111111111111111111111111111111111111111111111111111111),
            evidenceHash: bytes32(0x2222222222222222222222222222222222222222222222222222222222222222),
            decision: 1,
            reasonHash: bytes32(0x3333333333333333333333333333333333333333333333333333333333333333),
            validUntil: 1_800_000_000
        });
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256(
                    "Resolution(bytes32 jobId,bytes32 evidenceHash,uint8 decision,bytes32 reasonHash,uint64 validUntil)"
                ),
                r
            )
        );
        bytes32 digest = FedoraTypes.digest(
            FedoraTypes.domainSeparator(44005, address(0x00000000000000000000000000000000000000E5)),
            structHash
        );
        assertEq(digest, 0xa07c788147500fa77a729ad9f5597679a9413032fa044a775e01cbe5e29c4f0a);
    }
}
