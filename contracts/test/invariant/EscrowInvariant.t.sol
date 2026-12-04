// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {Test, console} from "forge-std/Test.sol";
import {JobEscrow} from "../../src/JobEscrow.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {FedoraVault} from "../../src/FedoraVault.sol";
import {IFedoraVault} from "../../src/interfaces/IFedoraVault.sol";
import {IJobEscrow} from "../../src/interfaces/IJobEscrow.sol";
import {FedoraTypes} from "../../src/lib/FedoraTypes.sol";
import {MockERC20} from "../mocks/MockTokens.sol";

/// @notice Drives random sequences of lifecycle actions and records ghost accounting (T-SC11).
contract EscrowHandler is Test {
    MockERC20 public token;
    JobEscrow public escrow;
    FedoraVault public vault;
    address public platform;
    address public agent;
    address public provider;
    uint256 internal providerPk;
    address public evaluator;
    uint256 internal evaluatorPk;
    bytes32 public constant MANDATE = keccak256("inv-mandate");
    bytes32 public constant SERVICE = keccak256("inv-service");

    bytes32[] public jobs;
    mapping(bytes32 => uint256) public jobTotal;
    mapping(bytes32 => uint256) public paidForJob;
    mapping(bytes32 => uint8) public recordedTerminal;

    uint256 public ghostFunded;
    uint256 public ghostPaid;
    uint256 public ghostRefundsPaid;
    uint256 public ghostDonated;
    uint256 public ghostDeposited;
    uint256 public calls;
    uint256 public nFunded;
    uint256 public nSubmitted;
    uint256 public nAccepted;
    uint256 public nRejected;
    uint256 public nExpired;
    uint256 public nClaims;

    constructor(MockERC20 token_, JobEscrow escrow_, FedoraVault vault_, address platform_, address agent_) {
        token = token_;
        escrow = escrow_;
        vault = vault_;
        platform = platform_;
        agent = agent_;
        (provider, providerPk) = makeAddrAndKey("inv-provider");
        (evaluator, evaluatorPk) = makeAddrAndKey("inv-evaluator");
    }

    function recordDeposit(uint256 amount) external {
        ghostDeposited += amount;
    }

    function jobCount() external view returns (uint256) {
        return jobs.length;
    }

    /// Half the time act on the newest job, so submit and settle happen before deadlines pass.
    function _pick(uint256 seed) internal view returns (bytes32) {
        if (seed % 2 == 0) return jobs[jobs.length - 1];
        return jobs[(seed / 2) % jobs.length];
    }

    // ---------------------------------------------------------------- actions

    function fund(uint256 workerSeed, uint256 evalSeed, uint256 platSeed, uint256 deliverySeed, uint256 reviewSeed)
        external
    {
        calls++;
        uint256 w = bound(workerSeed, 0, 1e9);
        uint256 e = bound(evalSeed, 0, 1e8);
        uint256 p = bound(platSeed, 0, 1e8);
        if (w + e + p == 0) w = 1;
        if (token.balanceOf(address(vault)) < w + e + p) return;
        bytes32 jobId = keccak256(abi.encode("inv-job", jobs.length, vm.getBlockTimestamp()));
        uint64 delivery = uint64(vm.getBlockTimestamp() + bound(deliverySeed, 1, 1000));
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
            deliveryDeadline: delivery,
            reviewDeadline: delivery + uint64(bound(reviewSeed, 1, 1000))
        });
        bytes32 d = FedoraTypes.digest(vault.domainSeparator(), FedoraTypes.hashQuote(q));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(providerPk, d);
        vm.prank(agent);
        vault.fundJob(q, abi.encodePacked(r, s, v));
        jobs.push(jobId);
        jobTotal[jobId] = w + e + p;
        ghostFunded += w + e + p;
        nFunded++;
    }

    function submit(uint256 seed) external {
        if (jobs.length == 0) return;
        calls++;
        bytes32 jobId = _pick(seed);
        IJobEscrow.Job memory job = escrow.getJob(jobId);
        if (job.status != IJobEscrow.Status.FUNDED || vm.getBlockTimestamp() >= job.deliveryDeadline) return;
        vm.prank(provider);
        escrow.submit(jobId, keccak256(abi.encode("ev", jobId)));
        nSubmitted++;
    }

    function settle(uint256 seed, bool accept) external {
        if (jobs.length == 0) return;
        calls++;
        bytes32 jobId = _pick(seed);
        IJobEscrow.Job memory job = escrow.getJob(jobId);
        if (job.status != IJobEscrow.Status.SUBMITTED || vm.getBlockTimestamp() >= job.reviewDeadline) return;
        FedoraTypes.Verdict memory v = FedoraTypes.Verdict({
            jobId: jobId,
            evidenceHash: job.evidenceHash,
            decision: accept ? FedoraTypes.DECISION_ACCEPT : FedoraTypes.DECISION_REJECT,
            reasonHash: keccak256("reason"),
            validUntil: job.reviewDeadline
        });
        bytes32 d = FedoraTypes.digest(escrow.domainSeparator(), FedoraTypes.hashVerdict(v));
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(evaluatorPk, d);
        escrow.settle(jobId, v, abi.encodePacked(r, s, vv));
        recordedTerminal[jobId] = uint8(escrow.getJob(jobId).status);
        if (accept) nAccepted++;
        else nRejected++;
    }

    function expire(uint256 seed) external {
        if (jobs.length == 0) return;
        calls++;
        bytes32 jobId = _pick(seed);
        IJobEscrow.Job memory job = escrow.getJob(jobId);
        bool ok = (job.status == IJobEscrow.Status.FUNDED && vm.getBlockTimestamp() >= job.deliveryDeadline)
            || (job.status == IJobEscrow.Status.SUBMITTED && vm.getBlockTimestamp() >= job.reviewDeadline);
        if (!ok) return;
        escrow.expire(jobId);
        recordedTerminal[jobId] = uint8(IJobEscrow.Status.EXPIRED);
        nExpired++;
    }

    function claim(uint256 seed, uint256 who) external {
        if (jobs.length == 0) return;
        calls++;
        bytes32 jobId = _pick(seed);
        address[4] memory b = [provider, evaluator, platform, address(vault)];
        for (uint256 k; k < 4; ++k) {
            address beneficiary = b[(who % 4 + k) % 4];
            uint256 amount = escrow.claimable(jobId, beneficiary);
            if (amount == 0) continue;
            escrow.claim(jobId, beneficiary);
            ghostPaid += amount;
            paidForJob[jobId] += amount;
            if (beneficiary == address(vault)) ghostRefundsPaid += amount;
            nClaims++;
            return;
        }
    }

    function warp(uint256 dt) external {
        calls++;
        vm.warp(vm.getBlockTimestamp() + bound(dt, 0, 400));
    }

    function donate(uint256 amount) external {
        calls++;
        amount = bound(amount, 1, 1e9);
        token.mint(address(escrow), amount);
        ghostDonated += amount;
    }

    // ---------------------------------------------------------------- views for invariants

    function sumOutstanding() external view returns (uint256 total) {
        address[4] memory b = [provider, evaluator, platform, address(vault)];
        for (uint256 i; i < jobs.length; ++i) {
            IJobEscrow.Job memory job = escrow.getJob(jobs[i]);
            if (job.status == IJobEscrow.Status.FUNDED || job.status == IJobEscrow.Status.SUBMITTED) {
                total += jobTotal[jobs[i]];
            } else {
                for (uint256 k; k < 4; ++k) {
                    total += escrow.claimable(jobs[i], b[k]);
                }
            }
        }
    }

    function anyJobOverpaid() external view returns (bool) {
        address[4] memory b = [provider, evaluator, platform, address(vault)];
        for (uint256 i; i < jobs.length; ++i) {
            uint256 credited = paidForJob[jobs[i]];
            for (uint256 k; k < 4; ++k) {
                credited += escrow.claimable(jobs[i], b[k]);
            }
            IJobEscrow.Status s = escrow.getJob(jobs[i]).status;
            bool terminal = uint8(s) >= uint8(IJobEscrow.Status.COMPLETED);
            if (terminal && credited != jobTotal[jobs[i]]) return true;
            if (!terminal && credited != 0) return true;
        }
        return false;
    }

    function terminalChanged() external view returns (bool) {
        for (uint256 i; i < jobs.length; ++i) {
            uint8 rec = recordedTerminal[jobs[i]];
            if (rec != 0 && rec != uint8(escrow.getJob(jobs[i]).status)) return true;
        }
        return false;
    }
}

/// @notice T-SC11: conservation and cap accounting hold across random action sequences (PRD SC-05).
contract EscrowInvariantTest is Test {
    EscrowHandler internal handler;
    MockERC20 internal token;
    JobEscrow internal escrow;
    FedoraVault internal vault;

    function setUp() public {
        vm.warp(1_796_299_000);
        token = new MockERC20();
        address platform = makeAddr("inv-platform");
        address owner = makeAddr("inv-owner");
        address agent = makeAddr("inv-agent");
        escrow = new JobEscrow(address(token), platform);
        VaultFactory factory = new VaultFactory(address(token), address(escrow));
        escrow.bindFactory(address(factory));
        vm.prank(owner);
        vault = FedoraVault(factory.createVault());

        handler = new EscrowHandler(token, escrow, vault, platform, agent);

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

        bytes4[] memory selectors = new bytes4[](7);
        selectors[0] = EscrowHandler.fund.selector;
        selectors[1] = EscrowHandler.submit.selector;
        selectors[2] = EscrowHandler.settle.selector;
        selectors[3] = EscrowHandler.expire.selector;
        selectors[4] = EscrowHandler.claim.selector;
        selectors[5] = EscrowHandler.warp.selector;
        selectors[6] = EscrowHandler.donate.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /// Escrow balance is exactly obligations plus unsolicited donations; no value appears or disappears.
    function invariant_conservation() public view {
        assertEq(token.balanceOf(address(escrow)), escrow.totalLiabilities() + handler.ghostDonated());
    }

    /// Every funded unit is either paid out or still owed: funded == paid + liabilities.
    function invariant_fundedEqualsPaidPlusOwed() public view {
        assertEq(handler.ghostFunded(), handler.ghostPaid() + escrow.totalLiabilities());
    }

    /// totalLiabilities equals open job totals plus unclaimed credits, computed independently.
    function invariant_liabilitiesBreakdown() public view {
        assertEq(escrow.totalLiabilities(), handler.sumOutstanding());
    }

    /// Credits plus payments for each terminal job equal its total exactly; open jobs have no credits.
    function invariant_noJobOverOrUnderCredited() public view {
        assertFalse(handler.anyJobOverpaid());
    }

    /// Gross cap accounting equals everything ever funded (refunds never restore authority).
    function invariant_capCountsGrossReservations() public view {
        assertEq(vault.cumulativeReserved(handler.MANDATE()), handler.ghostFunded());
    }

    /// Vault balance = deposits - funded + refunds claimed back.
    function invariant_vaultBalance() public view {
        assertEq(
            token.balanceOf(address(vault)),
            handler.ghostDeposited() - handler.ghostFunded() + handler.ghostRefundsPaid()
        );
    }

    /// Totals of effective operations across all runs, printed with -vv to show the fuzzer reaches every path.
    uint256 internal _f;
    uint256 internal _s;
    uint256 internal _a;
    uint256 internal _r;
    uint256 internal _x;
    uint256 internal _c;

    function afterInvariant() public {
        _f += handler.nFunded();
        _s += handler.nSubmitted();
        _a += handler.nAccepted();
        _r += handler.nRejected();
        _x += handler.nExpired();
        _c += handler.nClaims();
        console.log("funded/submitted/accepted/rejected/expired/claims", handler.nFunded(), handler.nSubmitted());
        console.log("  ", handler.nAccepted(), handler.nRejected(), handler.nExpired());
        console.log("  claims", handler.nClaims());
    }

    /// A terminal status never changes.
    function invariant_terminalStatesImmutable() public view {
        assertFalse(handler.terminalChanged());
    }
}
