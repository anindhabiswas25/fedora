// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.37;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IDisputeEscrow} from "./interfaces/IDisputeEscrow.sol";
import {IFedoraVault} from "./interfaces/IFedoraVault.sol";
import {IVaultFactory} from "./interfaces/IVaultFactory.sol";
import {FedoraTypes} from "./lib/FedoraTypes.sol";

/// @title DisputeEscrow
/// @notice Settlement mode "dispute-v1" (ADR-006; PRD v2 §18.4). UNAUDITED: testnet only.
/// @dev JobEscrow's lifecycle with one addition: the evaluator's signed verdict is a proposal, final only
///      after a challenge window. Within it, the party the proposal goes against may dispute once: the vault
///      owner against ACCEPT, the provider against REJECT. A fixed arbitrator (an immutable of this
///      deployment) may then sign ACCEPT or REJECT on the same evidence before the resolution deadline. If
///      it does not, the evaluator's verdict stands. Every final state is reached by permissionless calls;
///      nobody can change amounts, recipients or the arbitrator. No admin, no sweep, no pause, no upgrade.
///
///        FUNDED -> SUBMITTED -> DECIDED -> (finalize) COMPLETED | REJECTED
///                                     \-> DISPUTED -> (resolve | finalize) COMPLETED | REJECTED
///        FUNDED | SUBMITTED -> EXPIRED (full refund), as in JobEscrow
///
///      FedoraVault and VaultFactory are reused unchanged: a factory deployed with this escrow creates vaults
///      that fund only here, so a buyer opts in by using such a vault. JobEscrow and its jobs are untouched.
contract DisputeEscrow is IDisputeEscrow, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 internal constant RESOLUTION_TYPEHASH = keccak256(
        "Resolution(bytes32 jobId,bytes32 evidenceHash,uint8 decision,bytes32 reasonHash,uint64 validUntil)"
    );
    uint64 internal constant MAX_WINDOW = 30 days;

    address public immutable token;
    address public immutable platform;
    /// @notice The only key that can resolve a dispute; fixed for this deployment.
    address public immutable arbitrator;
    /// @notice Seconds after a verdict during which it can be disputed.
    uint64 public immutable challengeWindow;
    /// @notice Seconds after a dispute during which the arbitrator can resolve it.
    uint64 public immutable resolutionWindow;
    address public immutable deployer;
    address public factory;

    /// @notice Sum of all funded-but-unsettled totals plus all unclaimed credits. Invariant: balance >= this.
    uint256 public totalLiabilities;

    mapping(bytes32 jobId => Job) internal _jobs;
    mapping(bytes32 jobId => mapping(address beneficiary => uint256)) public claimable;

    constructor(
        address token_,
        address platform_,
        address arbitrator_,
        uint64 challengeWindow_,
        uint64 resolutionWindow_
    ) {
        if (token_ == address(0) || platform_ == address(0) || arbitrator_ == address(0)) revert ZeroAddress();
        if (arbitrator_ == platform_) revert InvalidParties();
        if (
            challengeWindow_ == 0 || challengeWindow_ > MAX_WINDOW || resolutionWindow_ == 0
                || resolutionWindow_ > MAX_WINDOW
        ) revert InvalidWindows();
        token = token_;
        platform = platform_;
        arbitrator = arbitrator_;
        challengeWindow = challengeWindow_;
        resolutionWindow = resolutionWindow_;
        deployer = msg.sender;
    }

    /// @notice One-time binding of the vault factory. Must run before any job can be funded.
    function bindFactory(address factory_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (factory != address(0)) revert FactoryAlreadyBound();
        if (factory_ == address(0)) revert ZeroAddress();
        if (IVaultFactory(factory_).escrow() != address(this) || IVaultFactory(factory_).token() != token) {
            revert FactoryMismatch();
        }
        factory = factory_;
        emit FactoryBound(factory_);
    }

    /// @notice Creates a FUNDED job and pulls the exact total from the calling vault (as JobEscrow).
    /// @dev The arbitrator must be independent of everyone on the job: provider, evaluator and vault owner.
    function createFunded(FedoraTypes.Quote calldata q) external nonReentrant {
        address f = factory;
        if (f == address(0)) revert FactoryNotBound();
        if (msg.sender != q.vault || !IVaultFactory(f).isVault(msg.sender)) revert NotRegisteredVault();
        if (q.token != token) revert WrongToken();
        if (q.platform != platform) revert WrongPlatform();
        if (q.jobId == bytes32(0)) revert ZeroJobId();
        if (_jobs[q.jobId].status != Status.NONE) revert JobExists();
        if (
            q.provider == address(0) || q.evaluator == address(0) || q.provider == q.evaluator
                || q.evaluator == q.platform || q.provider == arbitrator || q.evaluator == arbitrator
                || IFedoraVault(q.vault).owner() == arbitrator
        ) revert InvalidParties();
        if (!(block.timestamp < q.deliveryDeadline && q.deliveryDeadline < q.reviewDeadline)) {
            revert InvalidDeadlines();
        }
        uint256 total = FedoraTypes.totalFees(q);
        if (total == 0) revert ZeroTotal();

        Job storage job = _jobs[q.jobId];
        job.vault = q.vault;
        job.deliveryDeadline = q.deliveryDeadline;
        job.provider = q.provider;
        job.reviewDeadline = q.reviewDeadline;
        job.evaluator = q.evaluator;
        job.status = Status.FUNDED;
        job.workerFee = q.workerFee;
        job.evaluatorFee = q.evaluatorFee;
        job.platformFee = q.platformFee;
        job.mandateId = q.mandateId;
        job.serviceVersionHash = q.serviceVersionHash;
        job.termsHash = q.termsHash;
        totalLiabilities += total;
        emit JobFunded(q.jobId, q.vault, q.provider, q.termsHash, total);

        IERC20 t = IERC20(token);
        uint256 before = t.balanceOf(address(this));
        t.safeTransferFrom(msg.sender, address(this), total);
        uint256 received = t.balanceOf(address(this)) - before;
        if (received != total) revert UnexpectedBalanceDelta(total, received);
    }

    /// @notice Provider commits exactly one evidence hash before the delivery deadline.
    function submit(bytes32 jobId, bytes32 evidenceHash) external {
        Job storage job = _jobs[jobId];
        if (job.status != Status.FUNDED) revert InvalidStatus(job.status);
        if (msg.sender != job.provider) revert NotProvider();
        if (block.timestamp >= job.deliveryDeadline) revert DeadlinePassed();
        if (evidenceHash == bytes32(0)) revert ZeroEvidence();
        job.evidenceHash = evidenceHash;
        job.status = Status.SUBMITTED;
        emit EvidenceSubmitted(jobId, evidenceHash);
    }

    /// @notice Records the evaluator's signed ACCEPT or REJECT as a proposal and opens the challenge window.
    ///         Anyone may relay it. Nothing is credited yet.
    function settle(bytes32 jobId, FedoraTypes.Verdict calldata v, bytes calldata evaluatorSig)
        external
        nonReentrant
    {
        Job storage job = _jobs[jobId];
        if (job.status != Status.SUBMITTED) revert InvalidStatus(job.status);
        if (block.timestamp >= job.reviewDeadline) revert DeadlinePassed();
        if (v.jobId != jobId || v.evidenceHash != job.evidenceHash) revert VerdictMismatch();
        if (block.timestamp >= v.validUntil) revert VerdictExpired();
        if (v.decision != FedoraTypes.DECISION_ACCEPT && v.decision != FedoraTypes.DECISION_REJECT) {
            revert InvalidDecision(v.decision);
        }
        address signer =
            ECDSA.recover(FedoraTypes.digest(domainSeparator(), FedoraTypes.hashVerdict(v)), evaluatorSig);
        if (signer != job.evaluator) revert NotEvaluator(signer);

        job.status = Status.DECIDED;
        job.proposed = v.decision;
        job.reasonHash = v.reasonHash;
        // forge-lint: disable-next-line(unsafe-typecast) block timestamps fit in uint64 for billions of years
        uint64 deadline = uint64(block.timestamp) + challengeWindow;
        job.challengeDeadline = deadline;
        // forge-lint: disable-next-line(reentrancy-events) the only prior call is the ecrecover precompile
        emit VerdictProposed(jobId, v.decision, v.reasonHash, deadline);
    }

    /// @notice Disputes the proposed verdict, once, inside the challenge window. Only the party the proposal
    ///         goes against may: the vault owner against ACCEPT, the provider against REJECT.
    function dispute(bytes32 jobId, bytes32 reasonHash) external {
        Job storage job = _jobs[jobId];
        if (job.status != Status.DECIDED) revert InvalidStatus(job.status);
        if (block.timestamp >= job.challengeDeadline) revert DeadlinePassed();
        if (reasonHash == bytes32(0)) revert ZeroReason();
        address party =
            job.proposed == FedoraTypes.DECISION_ACCEPT ? IFedoraVault(job.vault).owner() : job.provider;
        if (msg.sender != party) revert NotDisputant();
        job.status = Status.DISPUTED;
        job.disputeReasonHash = reasonHash;
        // forge-lint: disable-next-line(unsafe-typecast) block timestamps fit in uint64 for billions of years
        uint64 deadline = uint64(block.timestamp) + resolutionWindow;
        job.resolutionDeadline = deadline;
        // forge-lint: disable-next-line(reentrancy-events) the only prior call is a view on a registered vault
        emit Disputed(jobId, msg.sender, reasonHash, deadline);
    }

    /// @notice Applies the arbitrator's signed resolution of a dispute, before the resolution deadline.
    ///         Anyone may relay it.
    function resolve(bytes32 jobId, Resolution calldata r, bytes calldata arbitratorSig)
        external
        nonReentrant
    {
        Job storage job = _jobs[jobId];
        if (job.status != Status.DISPUTED) revert InvalidStatus(job.status);
        if (block.timestamp >= job.resolutionDeadline) revert DeadlinePassed();
        if (r.jobId != jobId || r.evidenceHash != job.evidenceHash) revert VerdictMismatch();
        if (block.timestamp >= r.validUntil) revert VerdictExpired();
        if (r.decision != FedoraTypes.DECISION_ACCEPT && r.decision != FedoraTypes.DECISION_REJECT) {
            revert InvalidDecision(r.decision);
        }
        address signer =
            ECDSA.recover(FedoraTypes.digest(domainSeparator(), hashResolution(r)), arbitratorSig);
        if (signer != arbitrator) revert NotArbitrator(signer);
        // forge-lint: disable-next-line(reentrancy-events) the only prior call is the ecrecover precompile
        emit Resolved(jobId, r.decision, r.reasonHash);
        _finalize(jobId, job, r.decision, r.reasonHash);
    }

    /// @notice Permissionless: makes the proposed verdict final once nobody disputed it in time, or once a
    ///         dispute was left unresolved past its deadline (the evaluator's verdict then stands).
    function finalize(bytes32 jobId) external nonReentrant {
        Job storage job = _jobs[jobId];
        bool due = (job.status == Status.DECIDED && block.timestamp >= job.challengeDeadline)
            || (job.status == Status.DISPUTED && block.timestamp >= job.resolutionDeadline);
        if (!due) {
            if (job.status != Status.DECIDED && job.status != Status.DISPUTED) {
                revert InvalidStatus(job.status);
            }
            revert NotFinalizable();
        }
        _finalize(jobId, job, job.proposed, job.reasonHash);
    }

    /// @notice Permissionless timeout: a full refund to the vault once the applicable deadline has passed.
    ///         A job that has a verdict (DECIDED or DISPUTED) never expires: it finalizes instead.
    function expire(bytes32 jobId) external nonReentrant {
        Job storage job = _jobs[jobId];
        Status s = job.status;
        bool expirable = (s == Status.FUNDED && block.timestamp >= job.deliveryDeadline)
            || (s == Status.SUBMITTED && block.timestamp >= job.reviewDeadline);
        if (!expirable) {
            if (s != Status.FUNDED && s != Status.SUBMITTED) revert InvalidStatus(s);
            revert NotExpirable();
        }
        job.status = Status.EXPIRED;
        _credit(jobId, job.vault, job.workerFee + job.evaluatorFee + job.platformFee);
        emit JobFinalized(jobId, Status.EXPIRED, bytes32(0));
    }

    /// @notice Permissionless payout trigger. Transfers only to the recorded beneficiary.
    function claim(bytes32 jobId, address beneficiary) external nonReentrant {
        uint256 amount = claimable[jobId][beneficiary];
        if (amount == 0) revert NothingToClaim();
        claimable[jobId][beneficiary] = 0;
        totalLiabilities -= amount;
        emit ClaimPaid(jobId, beneficiary, amount);
        IERC20(token).safeTransfer(beneficiary, amount);
    }

    function getJob(bytes32 jobId) external view returns (Job memory) {
        return _jobs[jobId];
    }

    /// @notice EIP-712 domain for Verdict and Resolution messages: "Fedora", "1", chainid, this contract.
    function domainSeparator() public view returns (bytes32) {
        return FedoraTypes.domainSeparator(block.chainid, address(this));
    }

    function hashResolution(Resolution memory r) public pure returns (bytes32) {
        return keccak256(abi.encode(RESOLUTION_TYPEHASH, r));
    }

    /// @dev The same splits as JobEscrow: ACCEPT pays worker, evaluator and platform; REJECT pays the evaluator
    ///      and refunds the rest to the vault.
    function _finalize(bytes32 jobId, Job storage job, uint8 decision, bytes32 reasonHash) private {
        job.reasonHash = reasonHash;
        if (decision == FedoraTypes.DECISION_ACCEPT) {
            job.status = Status.COMPLETED;
            _credit(jobId, job.provider, job.workerFee);
            _credit(jobId, job.evaluator, job.evaluatorFee);
            _credit(jobId, platform, job.platformFee);
        } else {
            job.status = Status.REJECTED;
            _credit(jobId, job.evaluator, job.evaluatorFee);
            _credit(jobId, job.vault, job.workerFee + job.platformFee);
        }
        // forge-lint: disable-next-line(reentrancy-events) prior calls are ecrecover only
        emit JobFinalized(jobId, job.status, reasonHash);
    }

    function _credit(bytes32 jobId, address beneficiary, uint256 amount) private {
        if (amount == 0) return;
        claimable[jobId][beneficiary] += amount;
        // forge-lint: disable-next-line(reentrancy-events) callers made only ecrecover or view calls
        emit ClaimCredited(jobId, beneficiary, amount);
    }
}
