// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {Test, console} from "forge-std/Test.sol";
import {DisputeEscrow} from "../../src/DisputeEscrow.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {FedoraVault} from "../../src/FedoraVault.sol";
import {IFedoraVault} from "../../src/interfaces/IFedoraVault.sol";
import {IDisputeEscrow} from "../../src/interfaces/IDisputeEscrow.sol";
import {FedoraTypes} from "../../src/lib/FedoraTypes.sol";
import {MockERC20} from "../mocks/MockTokens.sol";

/// @notice Random lifecycles of "dispute-v1" jobs, including disputes, resolutions and fallbacks (ADR-006).
contract DisputeHandler is Test {
    MockERC20 public token;
    DisputeEscrow public escrow;
    FedoraVault public vault;
    address public platform;
    address public agent;
    address public owner;
    address public provider;
    uint256 internal providerPk;
    address public evaluator;
    uint256 internal evaluatorPk;
    uint256 internal arbitratorPk;
    bytes32 public constant MANDATE = keccak256("inv2-mandate");
    bytes32 public constant SERVICE = keccak256("inv2-service");

    bytes32[] public jobs;
    mapping(bytes32 => uint256) public jobTotal;
    mapping(bytes32 => uint256) public paidForJob;
    mapping(bytes32 => uint8) public recordedTerminal;

    uint256 public ghostFunded;
    uint256 public ghostPaid;
    uint256 public ghostRefundsPaid;
    uint256 public ghostDonated;
    uint256 public ghostDeposited;
    uint256 public nFunded;
    uint256 public nDecided;
    uint256 public nDisputed;
    uint256 public nResolved;
    uint256 public nFinalized;
    uint256 public nExpired;
    uint256 public nClaims;

    constructor(
        MockERC20 token_,
        DisputeEscrow escrow_,
        FedoraVault vault_,
        address platform_,
        address agent_,
        address owner_,
        uint256 arbitratorPk_
    ) {
        token = token_;
        escrow = escrow_;
        vault = vault_;
        platform = platform_;
        agent = agent_;
        owner = owner_;
        arbitratorPk = arbitratorPk_;
        (provider, providerPk) = makeAddrAndKey("inv2-provider");
        (evaluator, evaluatorPk) = makeAddrAndKey("inv2-evaluator");
    }

    function recordDeposit(uint256 amount) external {
        ghostDeposited += amount;
    }

    function _pick(uint256 seed) internal view returns (bytes32) {
        if (seed % 2 == 0) return jobs[jobs.length - 1];
        return jobs[(seed / 2) % jobs.length];
    }

    function _job(bytes32 id) internal view returns (IDisputeEscrow.Job memory) {
        return escrow.getJob(id);
    }

    function _mark(bytes32 id) internal {
        uint8 s = uint8(_job(id).status);
        if (s >= uint8(IDisputeEscrow.Status.COMPLETED)) recordedTerminal[id] = s;
    }

    function fund(uint256 w, uint256 e, uint256 p, uint256 delivery, uint256 review) external {
        w = bound(w, 0, 1e9);
        e = bound(e, 0, 1e8);
        p = bound(p, 0, 1e8);
        if (w + e + p == 0) w = 1;
        if (token.balanceOf(address(vault)) < w + e + p) return;
        bytes32 jobId = keccak256(abi.encode("inv2-job", jobs.length, vm.getBlockTimestamp()));
        uint64 d = uint64(vm.getBlockTimestamp() + bound(delivery, 1, 1000));
        FedoraTypes.Quote memory q = FedoraTypes.Quote({
            jobId: jobId,
            vault: address(vault),
            mandateId: MANDATE,
            provider: provider,
            evaluator: evaluator,
            platform: platform,
            token: address(token),
            serviceVersionHash: SERVICE,
            termsHash: keccak256(abi.encode("terms", jobId)),
            workerFee: w,
            evaluatorFee: e,
            platformFee: p,
            quoteExpiry: uint64(vm.getBlockTimestamp() + 100),
            deliveryDeadline: d,
            reviewDeadline: d + uint64(bound(review, 1, 1000))
        });
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(providerPk, FedoraTypes.digest(vault.domainSeparator(), FedoraTypes.hashQuote(q)));
        vm.prank(agent);
        vault.fundJob(q, abi.encodePacked(r, s, v));
        jobs.push(jobId);
        jobTotal[jobId] = w + e + p;
        ghostFunded += w + e + p;
        nFunded++;
    }

    /// One job driven through its deadlines: funded, submitted, decided, then possibly disputed and
    /// resolved, so the dispute paths interleave with every other random action.
    function lifecycle(uint256 seed, bool accept, bool disputeIt, bool resolveIt) external {
        this.fund(seed, seed >> 8, seed >> 16, 500, 500);
        if (jobs.length == 0) return;
        bytes32 id = jobs[jobs.length - 1];
        if (_job(id).status != IDisputeEscrow.Status.FUNDED) return;
        this.submit(0);
        this.settle(0, accept);
        if (disputeIt) this.dispute(0);
        if (disputeIt && resolveIt) this.resolve(0, !accept);
    }

    function submit(uint256 seed) external {
        if (jobs.length == 0) return;
        bytes32 id = _pick(seed);
        IDisputeEscrow.Job memory j = _job(id);
        if (j.status != IDisputeEscrow.Status.FUNDED || vm.getBlockTimestamp() >= j.deliveryDeadline) return;
        vm.prank(provider);
        escrow.submit(id, keccak256(abi.encode("ev", id)));
    }

    function settle(uint256 seed, bool accept) external {
        if (jobs.length == 0) return;
        bytes32 id = _pick(seed);
        IDisputeEscrow.Job memory j = _job(id);
        if (j.status != IDisputeEscrow.Status.SUBMITTED || vm.getBlockTimestamp() >= j.reviewDeadline) {
            return;
        }
        FedoraTypes.Verdict memory v = FedoraTypes.Verdict({
            jobId: id,
            evidenceHash: j.evidenceHash,
            decision: accept ? 1 : 2,
            reasonHash: keccak256("r"),
            validUntil: j.reviewDeadline
        });
        (uint8 vv, bytes32 r, bytes32 s) =
            vm.sign(evaluatorPk, FedoraTypes.digest(escrow.domainSeparator(), FedoraTypes.hashVerdict(v)));
        escrow.settle(id, v, abi.encodePacked(r, s, vv));
        nDecided++;
    }

    function dispute(uint256 seed) external {
        if (jobs.length == 0) return;
        bytes32 id = _pick(seed);
        IDisputeEscrow.Job memory j = _job(id);
        if (j.status != IDisputeEscrow.Status.DECIDED || vm.getBlockTimestamp() >= j.challengeDeadline) {
            return;
        }
        vm.prank(j.proposed == 1 ? owner : provider);
        escrow.dispute(id, keccak256("d"));
        nDisputed++;
    }

    function resolve(uint256 seed, bool accept) external {
        if (jobs.length == 0) return;
        bytes32 id = _pick(seed);
        IDisputeEscrow.Job memory j = _job(id);
        if (j.status != IDisputeEscrow.Status.DISPUTED || vm.getBlockTimestamp() >= j.resolutionDeadline) {
            return;
        }
        IDisputeEscrow.Resolution memory res = IDisputeEscrow.Resolution({
            jobId: id,
            evidenceHash: j.evidenceHash,
            decision: accept ? 1 : 2,
            reasonHash: keccak256("ruling"),
            validUntil: j.resolutionDeadline
        });
        (uint8 vv, bytes32 r, bytes32 s) =
            vm.sign(arbitratorPk, FedoraTypes.digest(escrow.domainSeparator(), escrow.hashResolution(res)));
        escrow.resolve(id, res, abi.encodePacked(r, s, vv));
        _mark(id);
        nResolved++;
    }

    function finalize(uint256 seed) external {
        if (jobs.length == 0) return;
        bytes32 id = _pick(seed);
        IDisputeEscrow.Job memory j = _job(id);
        bool due = (j.status == IDisputeEscrow.Status.DECIDED
                && vm.getBlockTimestamp() >= j.challengeDeadline)
            || (j.status == IDisputeEscrow.Status.DISPUTED && vm.getBlockTimestamp() >= j.resolutionDeadline);
        if (!due) return;
        escrow.finalize(id);
        _mark(id);
        nFinalized++;
    }

    function expire(uint256 seed) external {
        if (jobs.length == 0) return;
        bytes32 id = _pick(seed);
        IDisputeEscrow.Job memory j = _job(id);
        bool ok = (j.status == IDisputeEscrow.Status.FUNDED && vm.getBlockTimestamp() >= j.deliveryDeadline)
            || (j.status == IDisputeEscrow.Status.SUBMITTED && vm.getBlockTimestamp() >= j.reviewDeadline);
        if (!ok) return;
        escrow.expire(id);
        _mark(id);
        nExpired++;
    }

    function claim(uint256 seed, uint256 who) external {
        if (jobs.length == 0) return;
        bytes32 id = _pick(seed);
        address[4] memory b = [provider, evaluator, platform, address(vault)];
        for (uint256 k; k < 4; ++k) {
            address beneficiary = b[(who % 4 + k) % 4];
            uint256 amount = escrow.claimable(id, beneficiary);
            if (amount == 0) continue;
            escrow.claim(id, beneficiary);
            ghostPaid += amount;
            paidForJob[id] += amount;
            if (beneficiary == address(vault)) ghostRefundsPaid += amount;
            nClaims++;
            return;
        }
    }

    function warp(uint256 dt) external {
        // Mostly short steps (deliveries and verdicts happen), sometimes past a window (finalize, fallback).
        vm.warp(vm.getBlockTimestamp() + (dt % 5 == 0 ? bound(dt, 1 days, 3 days) : bound(dt, 0, 120)));
    }

    function donate(uint256 amount) external {
        amount = bound(amount, 1, 1e9);
        token.mint(address(escrow), amount);
        ghostDonated += amount;
    }

    function sumOutstanding() external view returns (uint256 total) {
        address[4] memory b = [provider, evaluator, platform, address(vault)];
        for (uint256 i; i < jobs.length; ++i) {
            IDisputeEscrow.Status s = _job(jobs[i]).status;
            if (uint8(s) < uint8(IDisputeEscrow.Status.COMPLETED)) {
                total += jobTotal[jobs[i]];
            } else {
                for (uint256 k; k < 4; ++k) {
                    total += escrow.claimable(jobs[i], b[k]);
                }
            }
        }
    }

    function anyJobMiscredited() external view returns (bool) {
        address[4] memory b = [provider, evaluator, platform, address(vault)];
        for (uint256 i; i < jobs.length; ++i) {
            uint256 credited = paidForJob[jobs[i]];
            for (uint256 k; k < 4; ++k) {
                credited += escrow.claimable(jobs[i], b[k]);
            }
            bool terminal = uint8(_job(jobs[i]).status) >= uint8(IDisputeEscrow.Status.COMPLETED);
            if (terminal && credited != jobTotal[jobs[i]]) return true;
            if (!terminal && credited != 0) return true; // nothing is credited before a final state
        }
        return false;
    }

    function terminalChanged() external view returns (bool) {
        for (uint256 i; i < jobs.length; ++i) {
            uint8 rec = recordedTerminal[jobs[i]];
            if (rec != 0 && rec != uint8(_job(jobs[i]).status)) return true;
        }
        return false;
    }
}

/// @notice B-07 for "dispute-v1": conservation, exact per-job crediting and immutable final states hold
///         across random sequences including disputes, resolutions and fallbacks.
contract DisputeEscrowInvariantTest is Test {
    DisputeHandler internal handler;
    MockERC20 internal token;
    DisputeEscrow internal escrow;
    FedoraVault internal vault;

    function setUp() public {
        vm.warp(1_796_299_000);
        token = new MockERC20();
        address platform = makeAddr("inv2-platform");
        address owner = makeAddr("inv2-owner");
        address agent = makeAddr("inv2-agent");
        (address arbitrator, uint256 arbitratorPk) = makeAddrAndKey("inv2-arbitrator");
        escrow = new DisputeEscrow(address(token), platform, arbitrator, 1 days, 2 days);
        VaultFactory factory = new VaultFactory(address(token), address(escrow));
        escrow.bindFactory(address(factory));
        vm.prank(owner);
        vault = FedoraVault(factory.createVault());
        handler = new DisputeHandler(token, escrow, vault, platform, agent, owner, arbitratorPk);
        uint256 deposit = 1e15;
        token.mint(owner, deposit);
        vm.startPrank(owner);
        token.approve(address(vault), deposit);
        vault.deposit(deposit);
        vault.createMandate(
            handler.MANDATE(),
            IFedoraVault.MandateParams({
                agent: agent,
                validFrom: uint64(vm.getBlockTimestamp()),
                validUntil: uint64(vm.getBlockTimestamp() + 3650 days),
                maxJobDuration: 365 days,
                totalCap: type(uint128).max,
                dailyCap: type(uint128).max,
                perJobCap: type(uint128).max
            })
        );
        vault.setAllowed(handler.MANDATE(), handler.SERVICE(), handler.provider(), handler.evaluator(), true);
        vm.stopPrank();
        handler.recordDeposit(deposit);

        bytes4[] memory selectors = new bytes4[](11);
        selectors[0] = DisputeHandler.fund.selector;
        selectors[1] = DisputeHandler.submit.selector;
        selectors[2] = DisputeHandler.settle.selector;
        selectors[3] = DisputeHandler.dispute.selector;
        selectors[4] = DisputeHandler.resolve.selector;
        selectors[5] = DisputeHandler.finalize.selector;
        selectors[6] = DisputeHandler.expire.selector;
        selectors[7] = DisputeHandler.claim.selector;
        selectors[8] = DisputeHandler.warp.selector;
        selectors[9] = DisputeHandler.donate.selector;
        selectors[10] = DisputeHandler.lifecycle.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    function invariant_conservation() public view {
        assertEq(token.balanceOf(address(escrow)), escrow.totalLiabilities() + handler.ghostDonated());
    }

    function invariant_fundedEqualsPaidPlusOwed() public view {
        assertEq(handler.ghostFunded(), handler.ghostPaid() + escrow.totalLiabilities());
    }

    function invariant_liabilitiesBreakdown() public view {
        assertEq(escrow.totalLiabilities(), handler.sumOutstanding());
    }

    function invariant_exactCreditingAndNothingBeforeFinal() public view {
        assertFalse(handler.anyJobMiscredited());
    }

    function invariant_capCountsGrossReservations() public view {
        assertEq(vault.cumulativeReserved(handler.MANDATE()), handler.ghostFunded());
    }

    function invariant_vaultBalance() public view {
        assertEq(
            token.balanceOf(address(vault)),
            handler.ghostDeposited() - handler.ghostFunded() + handler.ghostRefundsPaid()
        );
    }

    function invariant_terminalStatesImmutable() public view {
        assertFalse(handler.terminalChanged());
    }

    function afterInvariant() public view {
        console.log("funded/decided/disputed", handler.nFunded(), handler.nDecided(), handler.nDisputed());
        console.log(
            "resolved/finalized/expired", handler.nResolved(), handler.nFinalized(), handler.nExpired()
        );
        console.log("claims", handler.nClaims());
    }
}
